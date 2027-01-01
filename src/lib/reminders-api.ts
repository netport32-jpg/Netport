/** Settings → Messages: reminder days, quiet hours and what goes out in the next 24 hours. */
import { api } from "./api";

export interface ReminderPrefs {
  /** Days before the package ends; 0 is the same day. */
  before: number[];
  /** Days after it ended. */
  after: number[];
  quiet: boolean;
  /** Whole hours, 0 to 23. */
  quietFrom: number;
  quietTo: number;
}

export interface PlannedReminders {
  reminders: number;
  bySms: boolean;
  /** Null: sent through the ISP's own gateway, so NetPort charges nothing. */
  costKes: number | null;
  /** Set while the quiet hours last. */
  quietUntil: string | null;
}

export const remindersKey = ["admin", "reminders", "settings"];
export const plannedKey = ["admin", "reminders", "planned"];

export const remindersApi = {
  settings: () => api.get<ReminderPrefs>("/reminders/settings"),
  setSettings: (p: ReminderPrefs) => api.put<ReminderPrefs>("/reminders/settings", p),
  planned: () => api.get<PlannedReminders>("/reminders/planned"),
};
