export function relativeNotificationDate(value: string, now: number): string {
  const seconds = Math.max(0, Math.floor((now - Date.parse(value)) / 1000));
  if (!Number.isFinite(seconds)) return '—';
  if (seconds < 60) return 'Just now';
  const units: Array<[number, string]> = [[31536000, 'year'], [2592000, 'month'], [604800, 'week'], [86400, 'day'], [3600, 'hour'], [60, 'minute']];
  const [size, label] = units.find(([size]) => seconds >= size)!;
  const amount = Math.floor(seconds / size);
  return `${amount} ${label}${amount === 1 ? '' : 's'} ago`;
}

export function notificationDuration(requestedAt: string | undefined, finishedAt: string): string {
  if (!requestedAt) return '—';
  const milliseconds = Date.parse(finishedAt) - Date.parse(requestedAt);
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return '—';
  const seconds = Math.floor(milliseconds / 1000);
  if (seconds < 60) return `${seconds} sec`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min${seconds % 60 ? ` ${seconds % 60} sec` : ''}`;
  const hours = Math.floor(minutes / 60);
  return `${hours} hr${minutes % 60 ? ` ${minutes % 60} min` : ''}`;
}
