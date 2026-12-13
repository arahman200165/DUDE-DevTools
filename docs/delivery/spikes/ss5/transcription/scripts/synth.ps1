# Synthesizes a script to 16 kHz 16-bit mono WAV with Windows SAPI (System.Speech).
param([Parameter(Mandatory)][string]$Text, [Parameter(Mandatory)][string]$Out, [string]$Voice = 'Microsoft David Desktop', [int]$Rate = 0)
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.SelectVoice($Voice); $s.Rate = $Rate
$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
$s.SetOutputToWaveFile($Out, $fmt)
$s.Speak((Get-Content -Raw -LiteralPath $Text))
$s.Dispose()
