export function isAutoRefreshPaused(settings, provider, minute) {
  if (!settings.get_boolean(`${provider}-pause-enabled`))
    return false;

  const start = settings.get_int(`${provider}-pause-start`);
  const end = settings.get_int(`${provider}-pause-end`);
  return start <= end ? minute >= start && minute < end : minute >= start || minute < end;
}
