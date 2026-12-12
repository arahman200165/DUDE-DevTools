// DUDE-DevTools ink-recognizer helper for the Hub (Phase 32-SS4, Milestone 984, PD-229).
//
//   dude-recognizer.exe              one JSON request on stdin, ONE JSON response on stdout, exit code 0
//
//   {"v":1,"command":"check"}
//   {"v":1,"command":"recognize","strokes":[{"start":0,"x":[...],"y":[...],"t":[...],"pressure":[...]}, ...]}
//
// The Hub (apps/hub/src/savesphere/recognition/windows-ink-engine.ts) spawns this executable once per job with an allowlisted environment, a scratch directory as its working directory and a wall-clock
// kill, so the rules below are the helper's half of the contract:
//
//  - ONE ink API per process. This helper uses only `Windows.UI.Input.Inking.InkRecognizerContainer` (the engine of PD-224); it never touches `InkAnalyzer`. Mixing the two APIs in one process
//    crashed intermittently in the Milestone 964 spike (heap corruption in 4 of 10 to 14 of 20 runs), and the root cause was not found.
//  - `%CommonProgramFiles%` is restored from SHGetKnownFolderPath(FOLDERID_ProgramFilesCommon) when it is missing, BEFORE any ink API call. The handwriting recognizers are registered under it: with
//    the Hub's scrubbed environment (SystemRoot, windir, TEMP, TMP) the container reports "no handwriting recognizers registered". `%SystemDrive%` is restored the same way, or the recognizer's cache
//    folder tree would be created under the current directory (found by the Milestone 973 smoke test).
//  - `init_apartment(multi_threaded)` and blocking `.get()`: no window, no UI thread, no package identity.
//  - `check` is the startup recognizer check: at least one English handwriting recognizer must be registered. When none is, the answer is `{"ok":true,"available":false,"reason":...}` with the DISTINCT
//    reason `handwriting-language-feature-missing` (no recognizer at all, the Windows optional "Handwriting" language feature is missing) or `english-recognizer-missing` (recognizers of other languages
//    only: the record claims `en`, so a German recognizer must never read English quietly). `recognize` answers the same way before reading anything.
//  - Every input is validated strictly and bounded (strokes, points per stroke, total points, request bytes, finite numbers in range). Anything else is exit code 3 with nothing on stdout.
//  - Any non-zero exit, an access violation (0xC0000005) or a hang the Hub kills is "engine unavailable" to the caller. This process never prints stroke data or recognized text anywhere except the response,
//    and writes nothing to disk. The crash dialog is switched off (SetErrorMode) so a fault ends the process at once with its exception code.
//
// An image command (`Windows.Media.Ocr` with WIC decoding) is NOT built: Tesseract is the default OCR engine on every Hub (PD-229), and the header-checked image limits (PD-236) live in
// apps/hub/src/savesphere/recognition/image-limits.ts, which runs in the Hub before an image reaches any decoder. If the recorded alternative is ever enabled, the command goes here after that check.
//
// Build: scripts/build-recognizer.ps1 (the same vswhere -> vcvars64 -> cl /std:c++20 discovery as scripts/build-network-helper.ps1; json_read.cpp is shared with windows-sys).
// Manual smoke test:   echo {"v":1,"command":"check"} | build\dude-recognizer.exe
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <unknwn.h>
#include <windows.h>
#include <shlobj.h>
#include <fcntl.h>
#include <io.h>

#pragma comment(lib, "shell32.lib")
#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "windowsapp.lib")

#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Foundation.Numerics.h>
#include <winrt/Windows.UI.Input.Inking.h>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <string>
#include <unordered_map>
#include <vector>

#include "../windows-sys/json_read.hpp"

namespace {

using sys::JsonValue;
namespace Inking = winrt::Windows::UI::Input::Inking;

// Hard bounds. The Hub enforces the same numbers before it spawns this process (windows-ink-engine.ts keeps them equal).
constexpr size_t kMaxStrokes = 4000;
constexpr size_t kMaxPointsPerStroke = 12000;
constexpr size_t kMaxTotalPoints = 150000;
constexpr size_t kMaxRequestBytes = 16u << 20;
constexpr size_t kMaxRequestSeparators = 1000000;  // commas: bounds the parsed tree before it is built (a JsonValue is about 120 bytes)
constexpr size_t kMaxResponseBytes = 4u << 20;
constexpr double kMaxCoordinate = 1000000.0;
constexpr double kMaxTime = 86400000.0;            // ms inside one stroke
constexpr double kMaxStart = 100000000000000.0;    // ms

constexpr const char* kEngine = "windows-ink-recognizer";
constexpr const char* kLanguage = "en";

// Exit codes. Zero is the only success; the Hub treats every other value, and a fault code such as 0xC0000005, as "engine unavailable".
constexpr int kExitBadInput = 3;
constexpr int kExitTooLarge = 4;
constexpr int kExitFailure = 5;

struct StrokeData {
  double start = 0;
  std::vector<double> x, y, t, pressure;
};

std::string narrow(const std::wstring& value) {
  if (value.empty()) return std::string();
  int size = WideCharToMultiByte(CP_UTF8, 0, value.data(), (int)value.size(), nullptr, 0, nullptr, nullptr);
  std::string out(size, '\0');
  WideCharToMultiByte(CP_UTF8, 0, value.data(), (int)value.size(), &out[0], size, nullptr, nullptr);
  return out;
}

void appendJsonString(std::string& out, const std::string& value) {
  out.push_back('"');
  for (unsigned char c : value) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) { char buf[8]; std::snprintf(buf, sizeof buf, "\\u%04x", c); out += buf; }
        else out.push_back((char)c);
    }
  }
  out.push_back('"');
}

void appendNumber(std::string& out, double value, const char* format) {
  char buf[48];
  std::snprintf(buf, sizeof buf, format, value);
  out += buf;
}

bool readAllStdin(std::string& out) {
  HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
  if (in == INVALID_HANDLE_VALUE || in == nullptr) return false;
  char buffer[65536];
  for (;;) {
    DWORD got = 0;
    if (!ReadFile(in, buffer, sizeof buffer, &got, nullptr)) return GetLastError() == ERROR_BROKEN_PIPE;
    if (got == 0) return true;
    if (out.size() + got > kMaxRequestBytes) return false;
    out.append(buffer, got);
  }
}

// An optional column: absent means "not sent" (the caller fills a default); present means it must be a bounded array of finite numbers in range.
bool numberColumn(const JsonValue* v, size_t maxCount, double lo, double hi, std::vector<double>& out, bool& present) {
  present = v != nullptr;
  if (!v) return true;
  if (v->kind != JsonValue::Array || v->items.size() > maxCount) return false;
  out.reserve(v->items.size());
  for (const JsonValue& item : v->items) {
    if (item.kind != JsonValue::Number || !std::isfinite(item.number) || item.number < lo || item.number > hi) return false;
    out.push_back(item.number);
  }
  return true;
}

// Strict parse of the strokes into columns. `x` and `y` are required and equal in length; `t` (default: 8 ms apart) and `pressure` (default 0.5) are optional, and when sent must match in length;
// `start` is optional (default 0). False for anything outside the bounds.
bool parseStrokes(const JsonValue& request, std::vector<StrokeData>& strokes) {
  const JsonValue* list = request.find("strokes");
  if (!list || list->kind != JsonValue::Array || list->items.size() > kMaxStrokes) return false;
  size_t total = 0;
  strokes.reserve(list->items.size());
  for (const JsonValue& item : list->items) {
    if (item.kind != JsonValue::Object) return false;
    StrokeData s;
    if (const JsonValue* start = item.find("start")) {
      if (start->kind != JsonValue::Number || !std::isfinite(start->number) || start->number < 0 || start->number > kMaxStart) return false;
      s.start = start->number;
    }
    bool hasX = false, hasY = false, hasT = false, hasP = false;
    if (!numberColumn(item.find("x"), kMaxPointsPerStroke, -kMaxCoordinate, kMaxCoordinate, s.x, hasX) || !hasX) return false;
    if (!numberColumn(item.find("y"), kMaxPointsPerStroke, -kMaxCoordinate, kMaxCoordinate, s.y, hasY) || !hasY) return false;
    if (!numberColumn(item.find("t"), kMaxPointsPerStroke, 0, kMaxTime, s.t, hasT)) return false;
    if (!numberColumn(item.find("pressure"), kMaxPointsPerStroke, 0, 1, s.pressure, hasP)) return false;
    if (s.x.empty() || s.x.size() != s.y.size()) return false;
    if (hasT && s.t.size() != s.x.size()) return false;
    if (hasP && s.pressure.size() != s.x.size()) return false;
    if (!hasT) { s.t.resize(s.x.size()); for (size_t i = 0; i < s.t.size(); i++) s.t[i] = (double)i * 8.0; }
    if (!hasP) s.pressure.assign(s.x.size(), 0.5);
    total += s.x.size();
    if (total > kMaxTotalPoints) return false;
    strokes.push_back(std::move(s));
  }
  return true;
}

// The handwriting recognizers are registered under %CommonProgramFiles%; a process with a scrubbed environment has none, and then the container reports "no handwriting recognizers registered".
// Restore it (and %SystemDrive%, which anchors the recognizer's cache path) BEFORE the first ink API call.
void restoreInkEnvironment() {
  wchar_t probe[4];
  if (GetEnvironmentVariableW(L"CommonProgramFiles", probe, 4) == 0) {
    PWSTR path = nullptr;
    if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_ProgramFilesCommon, 0, nullptr, &path)) && path) SetEnvironmentVariableW(L"CommonProgramFiles", path);
    if (path) CoTaskMemFree(path);
  }
  wchar_t drive[4];
  if (GetEnvironmentVariableW(L"SystemDrive", drive, 4) == 0) {
    wchar_t system[MAX_PATH];
    UINT n = GetSystemDirectoryW(system, MAX_PATH);
    if (n >= 2 && n < MAX_PATH && system[1] == L':') { system[2] = L'\0'; SetEnvironmentVariableW(L"SystemDrive", system); }
  }
}

// "Microsoft English (US) Handwriting Recognizer" first, any other English one second. Another language alone is refused.
bool pickEnglish(Inking::InkRecognizerContainer const& container, Inking::InkRecognizer& chosen) {
  Inking::InkRecognizer fallback{nullptr};
  for (auto const& recognizer : container.GetRecognizers()) {
    std::string name = narrow(std::wstring(recognizer.Name()));
    if (name.find("English (US)") != std::string::npos) { chosen = recognizer; return true; }
    if (!fallback && name.find("English") != std::string::npos) fallback = recognizer;
  }
  if (fallback) { chosen = fallback; return true; }
  return false;
}

std::string unavailable(const char* command, const char* reason, uint32_t registered) {
  return std::string("{\"ok\":true,\"command\":\"") + command + "\",\"available\":false,\"reason\":\"" + reason + "\",\"engine\":\"" + kEngine + "\",\"language\":\"" + kLanguage +
         "\",\"registered\":" + std::to_string(registered) + ",\"lines\":[]}";
}

// Opens the container and picks the recognizer. Returns an `unavailable` document in `refusal` when the check fails.
bool openRecognizer(const char* command, Inking::InkRecognizerContainer& container, Inking::InkRecognizer& chosen, std::string& refusal) {
  uint32_t registered = container.GetRecognizers().Size();
  if (registered == 0) { refusal = unavailable(command, "handwriting-language-feature-missing", 0); return false; }
  if (!pickEnglish(container, chosen)) { refusal = unavailable(command, "english-recognizer-missing", registered); return false; }
  container.SetDefaultRecognizer(chosen);
  return true;
}

std::string runCheck() {
  Inking::InkRecognizerContainer container;
  Inking::InkRecognizer chosen{nullptr};
  std::string refusal;
  if (!openRecognizer("check", container, chosen, refusal)) return refusal;
  std::string out = std::string("{\"ok\":true,\"command\":\"check\",\"available\":true,\"engine\":\"") + kEngine + "\",\"language\":\"" + kLanguage + "\",\"registered\":" +
                    std::to_string(container.GetRecognizers().Size()) + ",\"recognizer\":";
  appendJsonString(out, narrow(std::wstring(chosen.Name())));
  out += ",\"lines\":[]}";
  return out;
}

struct Rect { float top, bottom; };

// Words come back in reading order; group them into visual lines by vertical overlap of the word's stroke bounds with the line so far.
std::string runRecognize(const std::vector<StrokeData>& input) {
  Inking::InkRecognizerContainer container;
  Inking::InkRecognizer chosen{nullptr};
  std::string refusal;
  if (!openRecognizer("recognize", container, chosen, refusal)) return refusal;
  std::string recognizerName = narrow(std::wstring(chosen.Name()));
  auto started = std::chrono::steady_clock::now();

  Inking::InkStrokeBuilder builder;
  Inking::InkStrokeContainer strokes;
  winrt::Windows::Foundation::Numerics::float3x2 identity = winrt::Windows::Foundation::Numerics::float3x2::identity();
  std::vector<size_t> sourceIndex;
  for (size_t i = 0; i < input.size(); i++) {
    const StrokeData& s = input[i];
    std::vector<Inking::InkPoint> points;
    points.reserve(s.x.size() + 1);
    for (size_t p = 0; p < s.x.size(); p++) {
      uint64_t micros = (uint64_t)((s.start + s.t[p]) * 1000.0);
      points.emplace_back(winrt::Windows::Foundation::Point{(float)s.x[p], (float)s.y[p]}, (float)s.pressure[p], 0.0f, 0.0f, micros);
    }
    // A dot (a tap, the dot of an i): the builder wants a segment, so give it two identical points.
    if (points.size() == 1) points.push_back(points[0]);
    try {
      strokes.AddStroke(builder.CreateStrokeFromInkPoints(points, identity));
      sourceIndex.push_back(i);
    } catch (winrt::hresult_error const&) {
      // A stroke the builder refuses is left out; its index simply never appears in a line.
    }
  }
  std::unordered_map<uint32_t, size_t> indexById;
  {
    size_t k = 0;
    for (auto const& stroke : strokes.GetStrokes()) {
      if (k < sourceIndex.size()) indexById[stroke.Id()] = sourceIndex[k];
      k++;
    }
  }

  auto results = container.RecognizeAsync(strokes, Inking::InkRecognitionTarget::All).get();

  struct Line { std::string text; Rect bounds; std::vector<size_t> strokes; };
  std::vector<Line> lines;
  for (auto const& result : results) {
    auto candidates = result.GetTextCandidates();
    if (candidates.Size() == 0) continue;
    std::string word = narrow(std::wstring(candidates.GetAt(0)));
    if (word.empty()) continue;
    float top = 3.4e38f, bottom = -3.4e38f;
    std::vector<size_t> ids;
    for (auto const& stroke : result.GetStrokes()) {
      auto box = stroke.BoundingRect();
      top = std::min(top, box.Y);
      bottom = std::max(bottom, box.Y + box.Height);
      auto found = indexById.find(stroke.Id());
      if (found != indexById.end()) ids.push_back(found->second);
    }
    if (top > bottom) { top = bottom = 0; }
    bool sameLine = false;
    if (!lines.empty()) {
      Rect& current = lines.back().bounds;
      float overlap = std::min(current.bottom, bottom) - std::max(current.top, top);
      float smaller = std::min(current.bottom - current.top, bottom - top);
      sameLine = overlap > 0 && (smaller <= 0 || overlap >= 0.5f * smaller);
    }
    if (!sameLine) {
      lines.push_back(Line{word, Rect{top, bottom}, ids});
      continue;
    }
    Line& line = lines.back();
    line.text += " " + word;
    line.bounds.top = std::min(line.bounds.top, top);
    line.bounds.bottom = std::max(line.bounds.bottom, bottom);
    line.strokes.insert(line.strokes.end(), ids.begin(), ids.end());
  }
  double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - started).count();

  std::string out = std::string("{\"ok\":true,\"command\":\"recognize\",\"available\":true,\"engine\":\"") + kEngine + "\",\"language\":\"" + kLanguage + "\",\"recognizer\":";
  appendJsonString(out, recognizerName);
  out += ",\"recognizeMs\":";
  appendNumber(out, ms, "%.0f");
  out += ",\"lines\":[";
  for (size_t i = 0; i < lines.size(); i++) {
    if (i) out.push_back(',');
    std::sort(lines[i].strokes.begin(), lines[i].strokes.end());
    lines[i].strokes.erase(std::unique(lines[i].strokes.begin(), lines[i].strokes.end()), lines[i].strokes.end());
    out += "{\"text\":";
    appendJsonString(out, lines[i].text);
    out += ",\"strokeIndexes\":[";
    for (size_t k = 0; k < lines[i].strokes.size(); k++) {
      if (k) out.push_back(',');
      out += std::to_string(lines[i].strokes[k]);
    }
    out += "]}";
  }
  out += "]}";
  return out;
}

int run() {
  std::string text;
  if (!readAllStdin(text)) return kExitTooLarge;
  // Bound the parsed tree before building it: a request that is all separators would otherwise cost far more memory than its byte size.
  if (std::count(text.begin(), text.end(), ',') > (std::ptrdiff_t)kMaxRequestSeparators) return kExitTooLarge;
  JsonValue request;
  if (!sys::parseJson(text, request) || request.kind != JsonValue::Object) return kExitBadInput;
  const JsonValue* version = request.find("v");
  if (!version || version->kind != JsonValue::Number || version->number != 1) return kExitBadInput;
  const JsonValue* command = request.find("command");
  if (!command || command->kind != JsonValue::String) return kExitBadInput;

  std::string out;
  if (command->string == "check") {
    out = runCheck();
  } else if (command->string == "recognize") {
    std::vector<StrokeData> strokes;
    if (!parseStrokes(request, strokes) || strokes.empty()) return kExitBadInput;
    out = runRecognize(strokes);
  } else {
    return kExitBadInput;
  }
  if (out.size() > kMaxResponseBytes) return kExitTooLarge;
  out.push_back('\n');
  std::fwrite(out.data(), 1, out.size(), stdout);
  std::fflush(stdout);
  return 0;
}

}  // namespace

int main() {
  // No crash dialog and no Windows Error Reporting UI: a fault ends the process at once and the caller sees its exception code.
  SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX | SEM_NOOPENFILEERRORBOX);
  _setmode(_fileno(stdout), _O_BINARY);
  try {
    winrt::init_apartment(winrt::apartment_type::multi_threaded);
    restoreInkEnvironment();
    return run();
  } catch (...) {
    return kExitFailure;
  }
}
