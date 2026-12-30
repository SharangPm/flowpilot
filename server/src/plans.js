// Single source of truth for plan limits. Enforced on the SERVER in
// app.js — the UI only mirrors these values for display.
export const PLANS = {
  free:     { id: 'free',     name: 'Free',     priceInr: 0,   maxWebsites: 1,        minIntervalMinutes: 24 * 60, aiSuggestions: false, priority: 0 },
  pro:      { id: 'pro',      name: 'Pro',      priceInr: 499, maxWebsites: 10,       minIntervalMinutes: 60,      aiSuggestions: true,  priority: 1 },
  business: { id: 'business', name: 'Business', priceInr: 1499, maxWebsites: Infinity, minIntervalMinutes: 15,    aiSuggestions: true,  priority: 2 },
};
export const SCHEDULES = [
  { id: '15min', label: 'Every 15 minutes', minutes: 15 },
  { id: 'hourly', label: 'Hourly', minutes: 60 },
  { id: 'daily', label: 'Daily', minutes: 24 * 60 },
  { id: 'weekly', label: 'Weekly', minutes: 7 * 24 * 60 },
];
export function scheduleAllowed(planId, scheduleId) {
  const plan = PLANS[planId] || PLANS.free;
  const s = SCHEDULES.find((x) => x.id === scheduleId);
  if (!s) return false;
  return s.minutes >= plan.minIntervalMinutes;
}
export function canAddWebsite(planId, currentCount) {
  const plan = PLANS[planId] || PLANS.free;
  return currentCount < plan.maxWebsites;
}
