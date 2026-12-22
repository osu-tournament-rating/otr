/**
 * The settings panels' static text, shared by the panels and the loading
 * screen, which prints it so each skeleton panel wraps to its loaded height.
 */
export const SETTINGS_COPY = {
  friends: 'Sync your osu! friends list to filter the leaderboard by friends.',
  apiKeys: 'Use o!TR in spreadsheets and other tools via the API.',
  apiKeysReminder:
    "Don't leave your keys in sheet templates or other files you share.",
  deleteAccount:
    'Permanently delete your account and your data. Your player profile will remain public.',
} as const;
