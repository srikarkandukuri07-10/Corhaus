export interface NotificationSettings {
  admin_inbox_message: boolean;
  admin_new_lead: boolean;
  admin_member_expiry: boolean;
  admin_expiry_days: number;
  admin_no_classes_tomorrow: boolean;
  admin_payment_received: boolean;
  member_booking_confirmed: boolean;
  member_payment_confirmed: boolean;
  member_session_reminder: boolean;
  member_studio_holiday: boolean;
  updated_by?: string | null;
  updated_at?: string | null;
}

export type NotificationToggleKey = Exclude<
  keyof NotificationSettings,
  "admin_expiry_days" | "updated_by" | "updated_at"
>;

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  admin_inbox_message: true,
  admin_new_lead: true,
  admin_member_expiry: true,
  admin_expiry_days: 7,
  admin_no_classes_tomorrow: true,
  admin_payment_received: true,
  member_booking_confirmed: true,
  member_payment_confirmed: true,
  member_session_reminder: true,
  member_studio_holiday: true,
};
