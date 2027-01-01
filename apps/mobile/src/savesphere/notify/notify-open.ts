import { isNotifyDeepLink } from '@dude-devtools/savesphere/notify/payload';

/**
 * Where a tap on the reminder notification goes (32-SS5, Milestone 1040, PD-260). The Kotlin trampoline records only a path that passed its twin of `isNotifyDeepLink`; this checks again (a path from outside is never
 * trusted) and maps the five list paths and an item id to the screens of the Android app. The notification said nothing about the item, and neither does the route: the screen resolves the id after unlock and shows
 * its own state if the item is gone. Anything that is not a valid path opens nothing.
 */
export const HOME_ROUTE = '/(tabs)/savesphere';

export function routeForNotifyPath(path: string | null): string | null {
  if (path === null || !isNotifyDeepLink(path)) return null;
  switch (path) {
    case '/savesphere/reminders':
    case '/app':
      return HOME_ROUTE;
    case '/savesphere/resurfaced':
      return '/savesphere/resurfaced';
    case '/savesphere/agenda':
      return '/savesphere/agenda';
    case '/savesphere/review':
      return '/savesphere/review';
    default:
      return path;
  }
}
