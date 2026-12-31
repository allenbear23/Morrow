// Canonical API contracts (Zod schemas + inferred TypeScript types)
// shared between Cloudflare Workers (runtime validation) and Next.js Web (static types).

import { z } from 'zod';
import { isValidDateKey } from './dates.ts';
import { ALLOWED_ATTACHMENT_MIMES, TODO_CATEGORIES } from './school.ts';
import { ALLOWED_SLIDE_EXTENSIONS, SLIDE_MAX_FILE_BYTES } from './slideFiles.ts';

export { ALLOWED_ATTACHMENT_MIMES, ALLOWED_SLIDE_EXTENSIONS, SLIDE_MAX_FILE_BYTES };

// ---------------------------------------------------------------------------
// Primitives & Envelopes
// ---------------------------------------------------------------------------

export const DateKeySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD')
  .refine(isValidDateKey, 'Expected a valid calendar date (YYYY-MM-DD)');
export const TimeHHMMSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected HH:MM');
export const SchoolDaySchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
]);
export const PeriodSchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
  z.literal(6),
  z.literal(7),
  z.literal(9),
]);
export const TodoCategorySchema = z.enum(TODO_CATEGORIES);

export const ApiErrorSchema = z.object({
  success: z.literal(false),
  error: z.string(),
  code: z.string().optional(),
});
export type ApiErrorResponse = z.infer<typeof ApiErrorSchema>;

// Hostname-level SSRF defense for server-side fetches: rejects localhost,
// internal-only suffixes and every IP literal (IPv4/IPv6, including the integer,
// hex and octal forms the WHATWG URL parser normalizes to dotted-quad).
// It cannot stop a DNS name from resolving to a private address at fetch time;
// Workers egress controls remain the backstop for that case.
function isPrivateHostname(hostname: string): boolean {
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  if (!host) return true;
  // Any IPv6 literal (brackets stripped above): loopback, unspecified,
  // IPv4-mapped/compatible, NAT64, 6to4, ULA/link-local/site-local/documentation.
  if (host.includes(':')) return true;
  // Every IPv4 dotted-quad literal, including CGNAT (100.64/10), 0.0.0.0,
  // loopback, link-local and RFC1918 ranges.
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true;
  // Single-label names (`localhost`, `metadata`, `instance-data`, `kubernetes`, ...)
  // are never valid public bridge targets.
  if (!host.includes('.')) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.svc') ||
    host.endsWith('.localdomain') ||
    host === 'home.arpa' ||
    host.endsWith('.home.arpa') ||
    host === 'lan' ||
    host.endsWith('.lan')
  ) {
    return true;
  }
  return false;
}

/** HTTPS URL without credentials pointing at a public host (SSRF-safe for server-side fetches). */
export function isPublicHttpsUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:') return false;
    if (!parsed.hostname) return false;
    if (parsed.username || parsed.password) return false;
    if (isPrivateHostname(parsed.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

const GOOGLE_CLASSROOM_LINK_HOSTS: ReadonlySet<string> = new Set([
  'classroom.google.com',
  'drive.google.com',
]);

/** Public HTTPS URL strictly on classroom.google.com or drive.google.com. */
export function isGoogleClassroomUrl(value: string): boolean {
  if (!isPublicHttpsUrl(value)) return false;
  try {
    const host = new URL(value).hostname.toLowerCase();
    return GOOGLE_CLASSROOM_LINK_HOSTS.has(host);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------

export const HealthResponseSchema = z.object({
  success: z.literal(true),
  status: z.enum(['ok', 'degraded']),
  service: z.literal('morrow-worker'),
  timestamp: z.string(),
  dbOk: z.boolean(),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

// ---------------------------------------------------------------------------
// Public Config
// ---------------------------------------------------------------------------

export const PublicConfigResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    liffId: z.string(),
    turnstileSiteKey: z.string(),
    weatherEnabled: z.boolean(),
    weatherLocation: z.string(),
    semesterStart: DateKeySchema,
    totalWeeks: z.number().int().positive(),
    secondaryBotReserved: z.literal(true),
  }),
});
export type PublicConfigResponse = z.infer<typeof PublicConfigResponseSchema>;

// ---------------------------------------------------------------------------
// Auth & User Profile
// ---------------------------------------------------------------------------

export const SessionUserSchema = z.object({
  userId: z.string().min(1),
  displayName: z.string(),
  pictureUrl: z.string().default(''),
  seatNumber: z.number().int().min(1).max(99).nullable(),
  isAdmin: z.boolean(),
  isEnvAdmin: z.boolean().optional(),
});
export type SessionUser = z.infer<typeof SessionUserSchema>;

export const AuthSessionRequestSchema = z
  .object({
    idToken: z.string().min(1).optional(),
    accessToken: z.string().min(1).optional(),
    code: z.string().min(1).optional(),
    redirectUri: z.string().url().optional(),
  })
  .refine(
    (v) => Boolean(v.idToken || v.accessToken || v.code),
    'One of idToken, accessToken, or code is required'
  );
export type AuthSessionRequest = z.infer<typeof AuthSessionRequestSchema>;

export const AuthSessionResponseSchema = z.object({
  success: z.literal(true),
  expiresAt: z.number().int().positive(),
  user: SessionUserSchema,
});
export type AuthSessionResponse = z.infer<typeof AuthSessionResponseSchema>;

export const AdminLoginRequestSchema = z.object({
  adminKey: z.string().min(1).max(256),
  turnstileToken: z.string().max(2048).optional(),
});
export type AdminLoginRequest = z.infer<typeof AdminLoginRequestSchema>;

export const AdminLoginResponseSchema = z.object({
  success: z.literal(true),
  expiresAt: z.number().int().positive(),
  isAdmin: z.literal(true),
  user: z
    .object({
      userId: z.string().min(1),
      displayName: z.string(),
      isAdmin: z.literal(true),
      pictureUrl: z.string().nullable(),
      seatNumber: z.number().int().min(1).max(99).nullable(),
    })
    .optional(),
});
export type AdminLoginResponse = z.infer<typeof AdminLoginResponseSchema>;

export const ClaimAdminRequestSchema = z.object({
  userId: z.string().regex(/^U[0-9a-fA-F-]{4,}$/).optional(),
});
export type ClaimAdminRequest = z.infer<typeof ClaimAdminRequestSchema>;

// Display names come from LINE OAuth or admin updates; members only update their own seat number here.
export const UserProfileUpdateRequestSchema = z.object({
  seatNumber: z.number().int().min(1).max(99).nullable(),
});
export type UserProfileUpdateRequest = z.infer<typeof UserProfileUpdateRequestSchema>;

export const UserProfileUpdateResponseSchema = z.object({
  success: z.literal(true),
  user: SessionUserSchema,
});
export type UserProfileUpdateResponse = z.infer<typeof UserProfileUpdateResponseSchema>;

export const LogoutResponseSchema = z.object({
  success: z.literal(true),
});
export type LogoutResponse = z.infer<typeof LogoutResponseSchema>;

// ---------------------------------------------------------------------------
// Schedules (Custom events / schedule entries table)
// ---------------------------------------------------------------------------

export const ScheduleItemSchema = z.object({
  id: z.number().int().positive(),
  title: z.string().min(1).max(120),
  category: z.string().default('course'),
  day_of_week: z.number().int().min(0).max(7).nullable(),
  start_time: z.string().min(1).max(20),
  end_time: z.string().min(1).max(20),
  location: z.string().max(120).nullable().optional(),
  instructor: z.string().max(80).nullable().optional(),
  color: z.string().max(20).default('#4F46E5'),
  note: z.string().max(500).nullable().optional(),
  is_recurring: z.union([z.literal(0), z.literal(1)]).default(1),
  specific_date: DateKeySchema.nullable().optional(),
  created_at: z.string().optional(),
});
export type ScheduleItem = z.infer<typeof ScheduleItemSchema>;

export const CreateScheduleRequestSchema = z.object({
  title: z.string().trim().min(1).max(120),
  category: z.string().trim().min(1).max(40).default('course'),
  day_of_week: z.number().int().min(0).max(7).nullable().optional(),
  start_time: z.string().trim().min(1).max(20),
  end_time: z.string().trim().min(1).max(20),
  location: z.string().trim().max(120).nullable().optional(),
  instructor: z.string().trim().max(80).nullable().optional(),
  color: z.string().trim().max(20).optional(),
  note: z.string().trim().max(500).nullable().optional(),
  is_recurring: z.union([z.literal(0), z.literal(1), z.boolean()]).optional(),
  specific_date: DateKeySchema.nullable().optional(),
});
export type CreateScheduleRequest = z.infer<typeof CreateScheduleRequestSchema>;

export const UpdateScheduleRequestSchema = CreateScheduleRequestSchema.partial();
export type UpdateScheduleRequest = z.infer<typeof UpdateScheduleRequestSchema>;

export const ScheduleListResponseSchema = z.object({
  success: z.literal(true),
  data: z.array(ScheduleItemSchema),
});
export type ScheduleListResponse = z.infer<typeof ScheduleListResponseSchema>;

// ---------------------------------------------------------------------------
// Todos (Timetable slot items)
// ---------------------------------------------------------------------------

export const TodoAuthorSchema = z.object({
  userId: z.string().max(128).optional(),
  name: z.string().max(60).optional(),
  displayName: z.string().max(60).optional(),
  pictureUrl: z.string().max(512).optional(),
  seatNumber: z.number().int().min(1).max(99).nullable().optional(),
});
export type TodoAuthor = z.infer<typeof TodoAuthorSchema>;

export const TodoSourceSchema = z.object({
  type: z.enum(['google_classroom']),
  itemKey: z.string().max(180).optional(),
  courseName: z.string().max(120).optional(),
  itemType: z.enum(['coursework', 'announcement']).optional(),
  title: z.string().max(200).optional(),
  link: z
    .string()
    .max(1024)
    .refine((v) => !v || isPublicHttpsUrl(v), 'Expected HTTPS URL')
    .optional(),
  dueDate: z.string().max(32).optional(),
  dueTime: z.string().max(16).optional(),
  publishedAt: z.string().max(64).optional(),
});
export type TodoSource = z.infer<typeof TodoSourceSchema>;

// Stricter write-side schema: new/client-submitted source links must target Google Classroom/Drive.
const TodoSourceWriteSchema = TodoSourceSchema.extend({
  link: z
    .string()
    .max(1024)
    .refine(
      (v) => !v || isGoogleClassroomUrl(v),
      'Expected Google Classroom or Google Drive HTTPS URL'
    )
    .optional(),
});

export const TodoItemSchema = z.object({
  text: z.string().trim().min(1).max(300),
  category: z.string().max(24).optional(),
  done: z.boolean().optional(),
  detail: z.string().max(4000).optional(),
  source: TodoSourceSchema.nullable().optional(),
  author: TodoAuthorSchema.nullable().optional(),
  createdAt: z.string().optional(),
});
export type TodoItem = z.infer<typeof TodoItemSchema>;

const TodoItemWriteSchema = TodoItemSchema.extend({
  source: TodoSourceWriteSchema.nullable().optional(),
});

export const TodoStoreSchema = z.record(z.string(), z.array(TodoItemSchema));
export type TodoStore = z.infer<typeof TodoStoreSchema>;

const TodoStoreWriteSchema = z.record(z.string(), z.array(TodoItemWriteSchema));

export const GetTodosResponseSchema = z.object({
  success: z.literal(true),
  data: TodoStoreSchema,
  updatedAt: z.string().max(64).optional(),
});
export type GetTodosResponse = z.infer<typeof GetTodosResponseSchema>;

export const SaveTodosRequestSchema = z.object({
  todos: TodoStoreWriteSchema,
  baseUpdatedAt: z.string().max(64).optional(),
});
export type SaveTodosRequest = z.infer<typeof SaveTodosRequestSchema>;

export const SaveTodosResponseSchema = z.object({
  success: z.literal(true),
  updatedAt: z.string(),
  data: TodoStoreSchema.optional(),
});
export type SaveTodosResponse = z.infer<typeof SaveTodosResponseSchema>;

export const SaveTodosConflictResponseSchema = z.object({
  success: z.literal(false),
  error: z.string(),
  code: z.literal('CONFLICT'),
  updatedAt: z.string().max(64).optional(),
  data: TodoStoreSchema.optional(),
});
export type SaveTodosConflictResponse = z.infer<typeof SaveTodosConflictResponseSchema>;

// ---------------------------------------------------------------------------
// Duties (Today / scheduled seat duties)
// ---------------------------------------------------------------------------

export const DutyAssignedPersonSchema = z.object({
  seatNumber: z.number().int().min(1).max(99),
  displayName: z.string().nullable(),
  userId: z.string().nullable(),
  label: z.string(),
});
export type DutyAssignedPerson = z.infer<typeof DutyAssignedPersonSchema>;

export const DutyEntrySchema = z.object({
  reminderId: z.number().int().positive(),
  title: z.string(),
  scheduleTime: TimeHHMMSchema,
  mode: z.enum(['order', 'random', 'random_cycle', 'fixed_groups']),
  assignedList: z.array(DutyAssignedPersonSchema),
  summaryText: z.string(),
});
export type DutyEntry = z.infer<typeof DutyEntrySchema>;

export const TodayDutiesResponseSchema = z.object({
  success: z.literal(true),
  dateKey: DateKeySchema,
  data: z.array(DutyEntrySchema),
});
export type TodayDutiesResponse = z.infer<typeof TodayDutiesResponseSchema>;

/** The day the signed-in member is on duty next; null when there is none to tell. */
export const NextDutyResponseSchema = z.object({
  success: z.literal(true),
  dateKey: DateKeySchema.nullable(),
});
export type NextDutyResponse = z.infer<typeof NextDutyResponseSchema>;

// ---------------------------------------------------------------------------
// Leaderboard & Contributions
// ---------------------------------------------------------------------------

export const LeaderboardEntrySchema = z.object({
  rank: z.number().int().positive(),
  userId: z.string(),
  displayName: z.string(),
  seatNumber: z.number().int().min(1).max(99).nullable(),
  points: z.number().int().nonnegative(),
  count: z.number().int().nonnegative(),
  examCount: z.number().int().nonnegative().optional(),
  homeworkCount: z.number().int().nonnegative().optional(),
  bringCount: z.number().int().nonnegative().optional(),
  otherCount: z.number().int().nonnegative().optional(),
});
export type LeaderboardEntry = z.infer<typeof LeaderboardEntrySchema>;

export const LeaderboardResponseSchema = z.object({
  success: z.literal(true),
  period: z.enum(['week', 'all']).default('all'),
  rules: z.object({
    exam: z.literal(3),
    homework: z.literal(2),
    bring: z.literal(2),
    other: z.literal(1),
  }),
  data: z.array(LeaderboardEntrySchema),
});
export type LeaderboardResponse = z.infer<typeof LeaderboardResponseSchema>;

export const RevokeContributionRequestSchema = z.object({
  items: z.array(TodoItemSchema).min(1).max(50),
});
export type RevokeContributionRequest = z.infer<typeof RevokeContributionRequestSchema>;

export const RevokeContributionResponseSchema = z.object({
  success: z.literal(true),
  removed: z.number().int().nonnegative(),
});
export type RevokeContributionResponse = z.infer<typeof RevokeContributionResponseSchema>;

// ---------------------------------------------------------------------------
// AI Parse (Text / Image / PDF -> Tasks or Answer)
// ---------------------------------------------------------------------------

export const AiAttachmentSchema = z.object({
  mimeType: z.enum(ALLOWED_ATTACHMENT_MIMES),
  data: z.string().min(1),
});
export type AiAttachment = z.infer<typeof AiAttachmentSchema>;

export const AiParseRequestSchema = z
  .object({
    text: z.string().max(500).default(''),
    attachments: z.array(AiAttachmentSchema).max(3).default([]),
    turnstileToken: z.string().optional(),
  })
  .refine(
    (v) => v.text.trim().length > 0 || v.attachments.length > 0,
    'Either text or at least one attachment is required'
  );
export type AiParseRequest = z.infer<typeof AiParseRequestSchema>;

export const AiParsedTaskSchema = z.object({
  date: DateKeySchema,
  week: z.number().int().min(1).max(21).optional(),
  day_of_week: SchoolDaySchema,
  day_name: z.string(),
  period: PeriodSchema,
  period_name: z.string(),
  subject: z.string(),
  slot_key: z.string().regex(/^(?:[1-7]|9)-[1-5]$/),
  category: z.enum(['exam', 'homework', 'bring', 'other', 'course']),
  category_tag: z.string(),
  content: z.string().min(1).max(200),
  text: z.string().min(1).max(200),
  detail: z.string().max(4000).optional(),
});
export type AiParsedTask = z.infer<typeof AiParsedTaskSchema>;

export const AiDeleteCriteriaSchema = z.object({
  week_num: z.number().int().min(1).max(21).nullable(),
  day_of_week: SchoolDaySchema.nullable(),
  period: PeriodSchema.nullable(),
  subject: z.string().nullable(),
  category: z.enum(['exam', 'homework', 'bring', 'other', 'all']).nullable(),
  keywords: z.array(z.string()).default([]),
});
export type AiDeleteCriteria = z.infer<typeof AiDeleteCriteriaSchema>;

export const AiAnswerCardItemSchema = z.object({
  label: z.string().min(1).max(32),
  value: z.string().min(1).max(80),
  tag: z.enum(['exam', 'homework', 'bring', 'other']).optional(),
});
export type AiAnswerCardItem = z.infer<typeof AiAnswerCardItemSchema>;

export const AiAnswerCardSchema = z.object({
  template: z.enum(['plain_text', 'qa_answer', 'schedule_brief', 'duty_notice', 'quick_tip']),
  badge: z.string().max(16).optional(),
  title: z.string().max(32).optional(),
  items: z.array(AiAnswerCardItemSchema).max(6).optional(),
  cta: z.enum(['timetable', 'slides', 'mo', 'none']).optional(),
  source_note: z.string().max(40).optional(),
});
export type AiAnswerCard = z.infer<typeof AiAnswerCardSchema>;

export const AiParseResponseSchema = z.object({
  success: z.literal(true),
  action: z.enum(['add', 'delete', 'answer', 'ignore', 'injection_blocked']),
  summary: z.string(),
  transcript: z.string().optional(),
  thoughts: z.string().optional(),
  answer: z.string().optional(),
  detected_subject: z.string().optional(),
  card: AiAnswerCardSchema.optional(),
  tasks: z.array(AiParsedTaskSchema).default([]),
  matched_ids: z.array(z.string()).optional(),
  delete_criteria: AiDeleteCriteriaSchema.optional(),
});
export type AiParseResponse = z.infer<typeof AiParseResponseSchema>;

// ---------------------------------------------------------------------------
// Pending Tasks (LINE Flex card -> /confirm-task)
// ---------------------------------------------------------------------------

export const PendingTaskRecordSchema = z.object({
  id: z.string().min(1),
  tasks: z.array(AiParsedTaskSchema),
  rawText: z.string(),
  createdAt: z.string(),
  expiresAt: z.number().int().positive(),
  createdByUserId: z.string().nullable(),
});
export type PendingTaskRecord = z.infer<typeof PendingTaskRecordSchema>;

export const GetPendingTaskResponseSchema = z.object({
  success: z.literal(true),
  data: PendingTaskRecordSchema,
});
export type GetPendingTaskResponse = z.infer<typeof GetPendingTaskResponseSchema>;

export const ConfirmPendingTaskRequestSchema = z.object({
  taskId: z.string().min(1).max(128),
  selectedTasks: z.array(AiParsedTaskSchema).min(1).max(50).optional(),
  author: TodoAuthorSchema.optional(),
});
export type ConfirmPendingTaskRequest = z.infer<typeof ConfirmPendingTaskRequestSchema>;

export const ConfirmPendingTaskResponseSchema = z.object({
  success: z.literal(true),
  message: z.string(),
  count: z.number().int().nonnegative(),
  author: z.string(),
  seatNumber: z.number().int().min(1).max(99).nullable(),
});
export type ConfirmPendingTaskResponse = z.infer<typeof ConfirmPendingTaskResponseSchema>;

export const CancelPendingTaskRequestSchema = z.object({
  taskId: z.string().min(1).max(128),
});
export type CancelPendingTaskRequest = z.infer<typeof CancelPendingTaskRequestSchema>;

// ---------------------------------------------------------------------------
// Seat Reminders (4 rotation modes)
// ---------------------------------------------------------------------------

export const SeatReminderModeSchema = z.enum([
  'order',
  'random',
  'random_cycle',
  'fixed_groups',
]);
export type SeatReminderMode = z.infer<typeof SeatReminderModeSchema>;

export const SeatReminderFormatSchema = z.enum(['text', 'both', 'card']);
export type SeatReminderFormat = z.infer<typeof SeatReminderFormatSchema>;

export const SeatReminderSchema = z.object({
  id: z.number().int().positive(),
  title: z.string().min(1).max(80),
  content: z.string().max(500).default(''),
  mode: SeatReminderModeSchema,
  count_per_time: z.number().int().min(1).max(45),
  seat_min: z.number().int().min(1).max(99),
  seat_max: z.number().int().min(1).max(99),
  exclude_seats: z.string().default(''),
  schedule_time: TimeHHMMSchema,
  // Read schema tolerates legacy '7' rows in production D1 (normalized to Sunday=0 on read);
  // write schema below enforces 0..6.
  schedule_days: z.string().regex(/^[0-7](?:,[0-7])*$/),
  send_format: SeatReminderFormatSchema,
  current_state: z.record(z.string(), z.unknown()).default({}),
  is_active: z.boolean(),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
});
export type SeatReminder = z.infer<typeof SeatReminderSchema>;

const SeatReminderInputObjectSchema = z.object({
  title: z.string().trim().min(1).max(80),
  content: z.string().trim().max(500).default(''),
  mode: SeatReminderModeSchema.default('order'),
  count_per_time: z.number().int().min(1).max(45).default(1),
  seat_min: z.number().int().min(1).max(99).default(1),
  seat_max: z.number().int().min(1).max(99).default(45),
  exclude_seats: z.string().max(200).default(''),
  schedule_time: TimeHHMMSchema.default('07:30'),
  schedule_days: z.string().regex(/^[0-6](?:,[0-6])*$/).default('1,2,3,4,5'),
  send_format: SeatReminderFormatSchema.default('text'),
  current_state: z.record(z.string(), z.unknown()).optional(),
  is_active: z.boolean().default(true),
});

export const CreateSeatReminderRequestSchema = SeatReminderInputObjectSchema.refine(
  (v) => v.seat_min <= v.seat_max,
  'seat_min must be <= seat_max'
);
export type CreateSeatReminderRequest = z.infer<typeof CreateSeatReminderRequestSchema>;

export const UpdateSeatReminderRequestSchema = SeatReminderInputObjectSchema.partial().refine(
  (v) => v.seat_min === undefined || v.seat_max === undefined || v.seat_min <= v.seat_max,
  'seat_min must be <= seat_max'
);
export type UpdateSeatReminderRequest = z.infer<typeof UpdateSeatReminderRequestSchema>;

export const SeatReminderAiPlanRequestSchema = z.object({
  instruction: z.string().trim().min(1).max(500),
});
export type SeatReminderAiPlanRequest = z.infer<typeof SeatReminderAiPlanRequestSchema>;

export const PlannedSeatReminderItemSchema = SeatReminderInputObjectSchema.extend({
  next_seat: z.number().int().min(1).max(99).optional(),
  summary: z.string().max(500).optional(),
}).refine((v) => v.seat_min <= v.seat_max, 'seat_min must be <= seat_max');
export type PlannedSeatReminderItem = z.infer<typeof PlannedSeatReminderItemSchema>;

export const SeatReminderAiPlanResponseSchema = z.object({
  success: z.literal(true),
  data: z.array(PlannedSeatReminderItemSchema),
  message: z.string(),
});
export type SeatReminderAiPlanResponse = z.infer<typeof SeatReminderAiPlanResponseSchema>;

export const SeatReminderAiApplyRequestSchema = z.object({
  reminders: z.array(CreateSeatReminderRequestSchema).min(1).max(20),
});
export type SeatReminderAiApplyRequest = z.infer<typeof SeatReminderAiApplyRequestSchema>;

// ---------------------------------------------------------------------------
// Admin Settings (non-secret runtime configuration + reserved secondary bot keys)
// ---------------------------------------------------------------------------

export const SettingsPayloadSchema = z.object({
  remind_time: TimeHHMMSchema,
  is_active: z.boolean(),
  line_group_id: z.string().max(128),
  weather_enabled: z.boolean(),
  weather_location: z.string().min(1).max(40),
  site_url: z.string().max(256),
  secondary_bot_enabled: z.boolean(),
  secondary_bot_target: z.string().max(128),
  secondary_bot_url: z.string().max(256),
  has_line_token: z.boolean(),
  has_gemini_key: z.boolean(),
  has_secondary_bot_token: z.boolean(),
});
export type SettingsPayload = z.infer<typeof SettingsPayloadSchema>;

const OptionalSiteUrlSchema = z
  .string()
  .trim()
  .max(256)
  .refine((v) => v === '' || isPublicHttpsUrl(v), '網址必須為不含帳密的公開 https:// 網址');

export const UpdateSettingsRequestSchema = z.object({
  remind_time: TimeHHMMSchema.optional(),
  is_active: z.union([z.boolean(), z.literal('0'), z.literal('1')]).optional(),
  line_group_id: z.string().trim().max(128).optional(),
  weather_enabled: z.union([z.boolean(), z.literal('0'), z.literal('1')]).optional(),
  weather_location: z.string().trim().min(1).max(40).optional(),
  site_url: OptionalSiteUrlSchema.optional(),
  secondary_bot_enabled: z.union([z.boolean(), z.literal('0'), z.literal('1')]).optional(),
  secondary_bot_target: z.string().trim().max(128).optional(),
  secondary_bot_url: OptionalSiteUrlSchema.optional(),
});
export type UpdateSettingsRequest = z.infer<typeof UpdateSettingsRequestSchema>;

// ---------------------------------------------------------------------------
// Admin Users & LINE Groups
// ---------------------------------------------------------------------------

export const UserRecordSchema = z.object({
  user_id: z.string(),
  display_name: z.string().nullable(),
  seat_number: z.number().int().min(1).max(99).nullable(),
  picture_url: z.string().nullable(),
  is_admin: z.boolean(),
  is_env_admin: z.boolean(),
  last_seen: z.string().nullable(),
  created_at: z.string().nullable(),
});
export type UserRecord = z.infer<typeof UserRecordSchema>;

export const ListUsersResponseSchema = z.object({
  success: z.literal(true),
  data: z.array(UserRecordSchema),
});
export type ListUsersResponse = z.infer<typeof ListUsersResponseSchema>;

export const UpdateUserRequestSchema = z.object({
  displayName: z.string().trim().min(1).max(30).optional(),
  seatNumber: z.number().int().min(1).max(99).nullable().optional(),
});
export type UpdateUserRequest = z.infer<typeof UpdateUserRequestSchema>;

export const ToggleUserAdminRequestSchema = z.object({
  isAdmin: z.boolean(),
});
export type ToggleUserAdminRequest = z.infer<typeof ToggleUserAdminRequestSchema>;

export const LineGroupSchema = z.object({
  group_id: z.string().min(1),
  group_name: z.string().nullable(),
  picture_url: z.string().nullable(),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
});
export type LineGroup = z.infer<typeof LineGroupSchema>;

export const ListGroupsResponseSchema = z.object({
  success: z.literal(true),
  selectedGroupId: z.string(),
  data: z.array(LineGroupSchema),
});
export type ListGroupsResponse = z.infer<typeof ListGroupsResponseSchema>;

export const SelectGroupRequestSchema = z.object({
  groupId: z.string().trim().min(1).max(128),
});
export type SelectGroupRequest = z.infer<typeof SelectGroupRequestSchema>;

// ---------------------------------------------------------------------------
// LINE Quota & Reminder Preview / Send
// ---------------------------------------------------------------------------

export const LineQuotaResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    type: z.enum(['limited', 'none', 'unknown']),
    value: z.number().int().nonnegative().nullable(),
    totalUsage: z.number().int().nonnegative(),
    remaining: z.number().int().nonnegative().nullable(),
    localMonthlyPushes: z.number().int().nonnegative(),
  }),
});
export type LineQuotaResponse = z.infer<typeof LineQuotaResponseSchema>;

export const WeatherForecastSchema = z.object({
  cityName: z.string(),
  condition: z.string(),
  tempMin: z.number(),
  tempMax: z.number(),
  pop: z.number().nullable(),
  singleLineText: z.string(),
});
export type WeatherForecast = z.infer<typeof WeatherForecastSchema>;

export const ReminderPreviewClassSchema = z.object({
  period: PeriodSchema,
  periodName: z.string(),
  time: z.string(),
  subject: z.string(),
  todos: z.array(TodoItemSchema),
});
export type ReminderPreviewClass = z.infer<typeof ReminderPreviewClassSchema>;

export const ReminderPreviewResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    targetDate: DateKeySchema,
    displayDateTitle: z.string(),
    weekNum: z.number().int().min(1).max(21),
    isHoliday: z.boolean(),
    holidayName: z.string().nullable(),
    exam: z
      .object({
        start: DateKeySchema,
        end: DateKeySchema,
        name: z.string(),
      })
      .nullable(),
    examCountdown: z
      .object({
        examName: z.string(),
        days: z.number().int().nonnegative(),
      })
      .nullable(),
    weather: WeatherForecastSchema.nullable(),
    duties: z.array(DutyEntrySchema),
    classes: z.array(ReminderPreviewClassSchema),
    text: z.string(),
    flexMessage: z.record(z.string(), z.unknown()),
  }),
});
export type ReminderPreviewResponse = z.infer<typeof ReminderPreviewResponseSchema>;

export const SendReminderRequestSchema = z.object({
  date: DateKeySchema.optional(),
  targetGroupId: z.string().trim().min(1).max(128).optional(),
});
export type SendReminderRequest = z.infer<typeof SendReminderRequestSchema>;

export const SendReminderResponseSchema = z.object({
  success: z.literal(true),
  targetDate: DateKeySchema,
  targetGroupId: z.string(),
  message: z.string(),
});
export type SendReminderResponse = z.infer<typeof SendReminderResponseSchema>;

// ---------------------------------------------------------------------------
// Secondary Bot (External LINE account bridge, admin-only)
// ---------------------------------------------------------------------------

const SecondaryBotBridgeUrlSchema = z
  .string()
  .trim()
  .max(256)
  .refine(
    (value) => value === '' || isPublicHttpsUrl(value),
    '橋接網址必須為不含帳密的公開 https:// 網址'
  );

export const SecondaryBotStatusValueSchema = z.enum([
  'connected',
  'disconnected',
  'waking',
  'disabled',
  'not_configured',
]);
export type SecondaryBotStatusValue = z.infer<typeof SecondaryBotStatusValueSchema>;

export const SecondaryBotUserSchema = z
  .object({
    displayName: z.string(),
    mid: z.string().nullable(),
  })
  .strict();
export type SecondaryBotUser = z.infer<typeof SecondaryBotUserSchema>;

export const SecondaryBotStatusResponseSchema = z
  .object({
    success: z.literal(true),
    data: z
      .object({
        enabled: z.boolean(),
        status: SecondaryBotStatusValueSchema,
        connected: z.boolean(),
        targetGroupId: z.string().nullable(),
        bridgeUrlConfigured: z.boolean(),
        bridgeUrlEnvLocked: z.boolean(),
        tokenConfigured: z.boolean(),
        user: SecondaryBotUserSchema.nullable(),
        loginStatus: z.string().nullable(),
        deviceProfile: z.string().nullable(),
        lastError: z.string().nullable(),
        message: z.string(),
      })
      .strict(),
  })
  .strict();
export type SecondaryBotStatusResponse = z.infer<typeof SecondaryBotStatusResponseSchema>;

export const SecondaryBotSettingsPatchSchema = z
  .object({
    enabled: z.boolean().optional(),
    targetGroupId: z.string().trim().max(128).nullable().optional(),
    bridgeUrl: SecondaryBotBridgeUrlSchema.nullable().optional(),
  })
  .strict();
export type SecondaryBotSettingsPatch = z.infer<typeof SecondaryBotSettingsPatchSchema>;

export const SecondaryBotSettingsPatchResponseSchema = z
  .object({
    success: z.literal(true),
  })
  .strict();
export type SecondaryBotSettingsPatchResponse = z.infer<
  typeof SecondaryBotSettingsPatchResponseSchema
>;

export const SecondaryBotQrStatusSchema = z.enum([
  'idle',
  'initializing',
  'waiting_scan',
  'waiting_pin',
  'logged_in',
  'error',
]);
export type SecondaryBotQrStatus = z.infer<typeof SecondaryBotQrStatusSchema>;

export const SecondaryBotQrStateSchema = z
  .object({
    status: SecondaryBotQrStatusSchema,
    url: z.string().nullable(),
    qrDataUrl: z.string().nullable(),
    pin: z.string().nullable(),
    error: z.string().nullable(),
    user: SecondaryBotUserSchema.nullable(),
    deviceProfile: z.string().nullable(),
  })
  .strict();
export type SecondaryBotQrState = z.infer<typeof SecondaryBotQrStateSchema>;

export const SecondaryBotQrResponseSchema = z
  .object({
    success: z.literal(true),
    data: SecondaryBotQrStateSchema,
  })
  .strict();
export type SecondaryBotQrResponse = z.infer<typeof SecondaryBotQrResponseSchema>;

export const SecondaryBotGroupSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
  })
  .strict();
export type SecondaryBotGroup = z.infer<typeof SecondaryBotGroupSchema>;

export const SecondaryBotGroupsResponseSchema = z
  .object({
    success: z.literal(true),
    data: z.array(SecondaryBotGroupSchema),
  })
  .strict();
export type SecondaryBotGroupsResponse = z.infer<typeof SecondaryBotGroupsResponseSchema>;

export const SecondaryBotLogoutResponseSchema = z
  .object({
    success: z.literal(true),
    data: z
      .object({
        success: z.boolean(),
      })
      .strict(),
    message: z.string(),
  })
  .strict();
export type SecondaryBotLogoutResponse = z.infer<typeof SecondaryBotLogoutResponseSchema>;

export const SecondaryBotTriggerRequestSchema = z
  .object({
    target: z.string().trim().min(1).max(128).optional(),
    force: z.boolean().optional(),
  })
  .strict();
export type SecondaryBotTriggerRequest = z.infer<typeof SecondaryBotTriggerRequestSchema>;

export const SecondaryBotTriggerResponseSchema = z
  .object({
    success: z.literal(true),
    data: z
      .object({
        target: z.string().min(1),
        messageId: z.string().nullable(),
        chatName: z.string().nullable(),
        unsendAfterMs: z.number().nullable(),
      })
      .strict(),
    message: z.string(),
  })
  .strict();
export type SecondaryBotTriggerResponse = z.infer<typeof SecondaryBotTriggerResponseSchema>;

export const SecondaryBotSendMentionSchema = z
  .object({
    start: z.number().int().min(0),
    end: z.number().int().min(0),
    all: z.boolean().optional(),
    mid: z.string().trim().max(128).optional(),
    name: z.string().trim().max(100).optional(),
  })
  .strict()
  .refine((m) => m.end > m.start, 'mention 的 end 必須大於 start');
export type SecondaryBotSendMention = z.infer<typeof SecondaryBotSendMentionSchema>;

export const SecondaryBotSendRequestSchema = z
  .object({
    target: z.string().trim().min(1).max(128).optional(),
    message: z.string().max(2000).optional(),
    mentionType: z.enum(['all', 'user', 'member']).optional(),
    mention: z.enum(['all', 'user', 'member']).optional(),
    mentionMid: z
      .string()
      .trim()
      .max(128)
      .regex(/^[Uu][0-9A-Za-z_-]+$/, 'mentionMid 必須為 U 開頭的 LINE User ID')
      .optional(),
    mentionName: z.string().trim().max(100).optional(),
    unsendAfterMs: z.number().int().min(0).max(60000).optional(),
    mentions: z.array(SecondaryBotSendMentionSchema).max(20).optional(),
  })
  .strict();
export type SecondaryBotSendRequest = z.infer<typeof SecondaryBotSendRequestSchema>;

export const SecondaryBotSendResponseSchema = z
  .object({
    success: z.literal(true),
    data: z
      .object({
        messageId: z.string().nullable(),
        chatId: z.string().nullable(),
        chatName: z.string().nullable(),
        message: z.string().nullable(),
        deduplicated: z.boolean(),
      })
      .strict(),
    message: z.string(),
  })
  .strict();
export type SecondaryBotSendResponse = z.infer<typeof SecondaryBotSendResponseSchema>;

export const SecondaryBotUnsendRequestSchema = z
  .object({
    messageId: z.string().trim().min(1).max(128),
  })
  .strict();
export type SecondaryBotUnsendRequest = z.infer<typeof SecondaryBotUnsendRequestSchema>;

export const SecondaryBotUnsendResponseSchema = z
  .object({
    success: z.literal(true),
    data: z
      .object({
        unsent: z.boolean(),
      })
      .strict(),
    message: z.string(),
  })
  .strict();
export type SecondaryBotUnsendResponse = z.infer<typeof SecondaryBotUnsendResponseSchema>;

// ---------------------------------------------------------------------------
// Presentations & Slide Submissions (D1-only chunked storage)
// ---------------------------------------------------------------------------

/** Raw byte size per D1 chunk (750 KiB raw -> ~1 MiB base64, well below D1's 2 MB row limit). */
export const SLIDE_CHUNK_BYTES = 750 * 1024;
/** Soft/hard cap for total raw slide bytes across D1 (300 MiB raw ~= 400 MB base64, safe inside D1 Free 500 MB). */
export const SLIDE_TOTAL_STORAGE_LIMIT_BYTES = 300 * 1024 * 1024;

export type AllowedSlideExtension = (typeof ALLOWED_SLIDE_EXTENSIONS)[number];

export const PresentationModeSchema = z.enum(['individual', 'group']);
export type PresentationMode = z.infer<typeof PresentationModeSchema>;

export const PresentationStatusSchema = z.enum(['open', 'closed']);
export type PresentationStatus = z.infer<typeof PresentationStatusSchema>;

export const SlideSubmissionTypeSchema = z.enum(['file', 'link']);
export type SlideSubmissionType = z.infer<typeof SlideSubmissionTypeSchema>;

export const PresentationSubmissionSchema = z.object({
  id: z.number().int().positive(),
  presentationId: z.number().int().positive(),
  userId: z.string().min(1),
  displayName: z.string(),
  seatNumber: z.number().int().min(1).max(99).nullable(),
  groupLabel: z.string(),
  membersText: z.string(),
  title: z.string(),
  note: z.string(),
  submissionType: SlideSubmissionTypeSchema,
  linkUrl: z.string(),
  fileName: z.string(),
  fileMime: z.string(),
  fileSize: z.number().int().min(0),
  hasFile: z.boolean(),
  fileCleared: z.boolean(),
  presented: z.boolean(),
  presentedOrder: z.number().int().min(1).max(999).nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type PresentationSubmission = z.infer<typeof PresentationSubmissionSchema>;

export const PresentationSessionSchema = z.object({
  id: z.number().int().positive(),
  title: z.string().min(1).max(120),
  subject: z.string().max(60),
  description: z.string().max(1000),
  mode: PresentationModeSchema,
  presentationDate: DateKeySchema.nullable(),
  dueAt: z.string().nullable(),
  allowLate: z.boolean(),
  status: PresentationStatusSchema,
  createdByUserId: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  submissionCount: z.number().int().min(0),
  presentedCount: z.number().int().min(0),
  totalFileBytes: z.number().int().min(0),
  mySubmission: PresentationSubmissionSchema.nullable(),
});
export type PresentationSession = z.infer<typeof PresentationSessionSchema>;

const OptionalDueAtSchema = z
  .string()
  .trim()
  .refine(
    (v) => v === '' || !Number.isNaN(Date.parse(v)),
    '截止時間必須為有效的日期時間格式'
  )
  .transform((v) => (v === '' ? null : new Date(v).toISOString()))
  .nullable()
  .optional();

const OptionalPresentationDateSchema = z
  .union([DateKeySchema, z.literal(''), z.null()])
  .transform((v) => (v === '' ? null : v))
  .optional();

export const CreatePresentationRequestSchema = z.object({
  title: z.string().trim().min(1, '請輸入報告名稱').max(120),
  subject: z.string().trim().max(60).optional().default(''),
  description: z.string().trim().max(1000).optional().default(''),
  mode: PresentationModeSchema.optional().default('individual'),
  presentationDate: OptionalPresentationDateSchema,
  dueAt: OptionalDueAtSchema,
  allowLate: z.boolean().optional().default(true),
  status: PresentationStatusSchema.optional().default('open'),
});
export type CreatePresentationRequest = z.infer<typeof CreatePresentationRequestSchema>;

export const UpdatePresentationRequestSchema = z.object({
  title: z.string().trim().min(1, '請輸入報告名稱').max(120).optional(),
  subject: z.string().trim().max(60).optional(),
  description: z.string().trim().max(1000).optional(),
  mode: PresentationModeSchema.optional(),
  presentationDate: OptionalPresentationDateSchema,
  dueAt: OptionalDueAtSchema,
  allowLate: z.boolean().optional(),
  status: PresentationStatusSchema.optional(),
});
export type UpdatePresentationRequest = z.infer<typeof UpdatePresentationRequestSchema>;

export const LinkSlideSubmissionRequestSchema = z.object({
  title: z.string().trim().max(120).optional().default(''),
  groupLabel: z.string().trim().max(40).optional().default(''),
  membersText: z.string().trim().max(200).optional().default(''),
  note: z.string().trim().max(500).optional().default(''),
  linkUrl: z
    .string()
    .trim()
    .min(1, '請貼上簡報連結')
    .max(1024, '連結過長')
    .refine((v) => isPublicHttpsUrl(v), '請輸入有效的公開 https:// 簡報連結'),
});
export type LinkSlideSubmissionRequest = z.infer<typeof LinkSlideSubmissionRequestSchema>;

export const AdminUpdateSubmissionRequestSchema = z.object({
  presented: z.boolean().optional(),
  presentedOrder: z.number().int().min(1).max(999).nullable().optional(),
  groupLabel: z.string().trim().max(40).optional(),
  membersText: z.string().trim().max(200).optional(),
  title: z.string().trim().max(120).optional(),
  note: z.string().trim().max(500).optional(),
});
export type AdminUpdateSubmissionRequest = z.infer<typeof AdminUpdateSubmissionRequestSchema>;

export const PresentationStorageStatsSchema = z.object({
  usedBytes: z.number().int().min(0),
  limitBytes: z.number().int().positive(),
  fileCount: z.number().int().min(0),
  chunkCount: z.number().int().min(0),
});
export type PresentationStorageStats = z.infer<typeof PresentationStorageStatsSchema>;

export const PresentationListResponseSchema = z.object({
  success: z.literal(true),
  data: z.array(PresentationSessionSchema),
});
export type PresentationListResponse = z.infer<typeof PresentationListResponseSchema>;

export const PresentationSingleResponseSchema = z.object({
  success: z.literal(true),
  data: PresentationSessionSchema,
});
export type PresentationSingleResponse = z.infer<typeof PresentationSingleResponseSchema>;

export const PresentationSubmissionListResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    presentation: PresentationSessionSchema,
    submissions: z.array(PresentationSubmissionSchema),
    storage: PresentationStorageStatsSchema,
  }),
});
export type PresentationSubmissionListResponse = z.infer<typeof PresentationSubmissionListResponseSchema>;

export const PresentationSubmissionSingleResponseSchema = z.object({
  success: z.literal(true),
  data: PresentationSubmissionSchema,
});
export type PresentationSubmissionSingleResponse = z.infer<typeof PresentationSubmissionSingleResponseSchema>;

export const PresentationStorageResponseSchema = z.object({
  success: z.literal(true),
  data: PresentationStorageStatsSchema,
});
export type PresentationStorageResponse = z.infer<typeof PresentationStorageResponseSchema>;

// ---------------------------------------------------------------------------
// Quick Slides (Direct upload without selecting a presentation session)
// ---------------------------------------------------------------------------

export const QuickSlideSchema = z.object({
  id: z.number().int().positive(),
  userId: z.string().min(1),
  displayName: z.string(),
  seatNumber: z.number().int().min(1).max(99).nullable(),
  title: z.string(),
  note: z.string(),
  submissionType: SlideSubmissionTypeSchema,
  linkUrl: z.string(),
  fileName: z.string(),
  fileMime: z.string(),
  fileSize: z.number().int().min(0),
  hasFile: z.boolean(),
  fileCleared: z.boolean(),
  presented: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type QuickSlide = z.infer<typeof QuickSlideSchema>;

export const LinkQuickSlideRequestSchema = z.object({
  title: z.string().trim().max(120).optional().default(''),
  note: z.string().trim().max(500).optional().default(''),
  linkUrl: z
    .string()
    .trim()
    .min(1, '請貼上簡報連結')
    .max(1024, '連結過長')
    .refine((v) => isPublicHttpsUrl(v), '請輸入有效的公開 https:// 簡報連結'),
});
export type LinkQuickSlideRequest = z.infer<typeof LinkQuickSlideRequestSchema>;

export const UpdateQuickSlideRequestSchema = z.object({
  presented: z.boolean().optional(),
  title: z.string().trim().max(120).optional(),
  note: z.string().trim().max(500).optional(),
});
export type UpdateQuickSlideRequest = z.infer<typeof UpdateQuickSlideRequestSchema>;

export const QuickSlideListResponseSchema = z.object({
  success: z.literal(true),
  data: z.array(QuickSlideSchema),
});
export type QuickSlideListResponse = z.infer<typeof QuickSlideListResponseSchema>;

export const QuickSlideAdminListResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    slides: z.array(QuickSlideSchema),
    storage: PresentationStorageStatsSchema,
  }),
});
export type QuickSlideAdminListResponse = z.infer<typeof QuickSlideAdminListResponseSchema>;

export const QuickSlideSingleResponseSchema = z.object({
  success: z.literal(true),
  data: QuickSlideSchema,
});
export type QuickSlideSingleResponse = z.infer<typeof QuickSlideSingleResponseSchema>;

// ---------------------------------------------------------------------------
// Classroom Desk Time-Limited Passkeys (No LINE login needed on classroom PC)
// ---------------------------------------------------------------------------

export const CLASSROOM_KEY_MIN_TTL_MINUTES = 5;
export const CLASSROOM_KEY_MAX_TTL_MINUTES = 1440;
export const CLASSROOM_KEY_DEFAULT_TTL_MINUTES = 120;

export const ClassroomAccessKeySchema = z.object({
  id: z.number().int().positive(),
  keyHint: z.string(),
  label: z.string(),
  createdByUserId: z.string(),
  expiresAt: z.number().int().positive(),
  revokedAt: z.number().int().positive().nullable(),
  lastUsedAt: z.number().int().positive().nullable(),
  createdAt: z.string(),
  isActive: z.boolean(),
});
export type ClassroomAccessKey = z.infer<typeof ClassroomAccessKeySchema>;

export const CreateClassroomKeyRequestSchema = z.object({
  label: z.string().trim().max(60).optional().default(''),
  ttlMinutes: z
    .number()
    .int()
    .min(CLASSROOM_KEY_MIN_TTL_MINUTES, '有效時間至少需 5 分鐘')
    .max(CLASSROOM_KEY_MAX_TTL_MINUTES, '有效時間最長為 24 小時')
    .optional()
    .default(CLASSROOM_KEY_DEFAULT_TTL_MINUTES),
});
export type CreateClassroomKeyRequest = z.infer<typeof CreateClassroomKeyRequestSchema>;

export const CreateClassroomKeyResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    key: ClassroomAccessKeySchema,
    code: z.string().min(6),
  }),
});
export type CreateClassroomKeyResponse = z.infer<typeof CreateClassroomKeyResponseSchema>;

export const ClassroomKeyListResponseSchema = z.object({
  success: z.literal(true),
  data: z.array(ClassroomAccessKeySchema),
});
export type ClassroomKeyListResponse = z.infer<typeof ClassroomKeyListResponseSchema>;

export const ClassroomDeskUnlockRequestSchema = z.object({
  code: z.string().trim().min(4, '請輸入限時金鑰').max(32, '金鑰格式不正確'),
});
export type ClassroomDeskUnlockRequest = z.infer<typeof ClassroomDeskUnlockRequestSchema>;

export const ClassroomDeskAccessInfoSchema = z.object({
  mode: z.enum(['key', 'admin']),
  label: z.string(),
  keyHint: z.string(),
  expiresAt: z.number().int().positive().nullable(),
});
export type ClassroomDeskAccessInfo = z.infer<typeof ClassroomDeskAccessInfoSchema>;

export const ClassroomDeskUnlockResponseSchema = z.object({
  success: z.literal(true),
  data: ClassroomDeskAccessInfoSchema,
});
export type ClassroomDeskUnlockResponse = z.infer<typeof ClassroomDeskUnlockResponseSchema>;

export const ClassroomDeskOverviewResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    access: ClassroomDeskAccessInfoSchema,
    quickSlides: z.array(QuickSlideSchema),
    presentations: z.array(PresentationSessionSchema),
  }),
});
export type ClassroomDeskOverviewResponse = z.infer<typeof ClassroomDeskOverviewResponseSchema>;

export const ClassroomDeskSubmissionsResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    presentation: PresentationSessionSchema,
    submissions: z.array(PresentationSubmissionSchema),
  }),
});
export type ClassroomDeskSubmissionsResponse = z.infer<typeof ClassroomDeskSubmissionsResponseSchema>;

// =============================================================================
// Music Request (integrated from song-request, streamlined for Morrow)
// =============================================================================

export const MusicQueueItemSchema = z.object({
  id: z.number().int().positive(),
  videoId: z.string().min(6).max(20),
  title: z.string(),
  channel: z.string(),
  thumbnail: z.string(),
  requesterId: z.string(),
  requesterName: z.string(),
  requesterPicture: z.string(),
  votes: z.number().int().min(0),
  votedByMe: z.boolean().optional().default(false),
  isMine: z.boolean(),
  voteStartedAt: z.number().int().positive().nullable(),
  sortOrder: z.number().int(),
  createdAt: z.string(),
});
export type MusicQueueItem = z.infer<typeof MusicQueueItemSchema>;

export const MusicHistoryItemSchema = z.object({
  id: z.number().int().positive(),
  videoId: z.string().min(6).max(20),
  title: z.string(),
  channel: z.string(),
  thumbnail: z.string(),
  requesterId: z.string(),
  requesterName: z.string(),
  playedAt: z.string(),
});
export type MusicHistoryItem = z.infer<typeof MusicHistoryItemSchema>;

export const MusicSettingsSchema = z.object({
  skipThreshold: z.number().int().min(1).max(30),
  voteTimeoutSec: z.number().int().min(15).max(300),
  volume: z.number().int().min(0).max(100),
  version: z.number().int().min(1),
});
export type MusicSettings = z.infer<typeof MusicSettingsSchema>;

export const MusicSearchResultSchema = z.object({
  videoId: z.string().min(6).max(20),
  title: z.string(),
  channel: z.string(),
  thumbnail: z.string(),
  source: z.enum(['youtube', 'history']),
  durationSec: z.number().int().min(0).optional(),
});
export type MusicSearchResult = z.infer<typeof MusicSearchResultSchema>;

export const MUSIC_RECOMMEND_PRESETS = [
  'similar',
  'discover',
  'energetic',
  'chill',
  'mandopop',
  'jpop_kpop',
  'western',
] as const;
export type MusicRecommendPreset = (typeof MUSIC_RECOMMEND_PRESETS)[number];

export const MusicRecommendRequestSchema = z.object({
  preset: z.enum(MUSIC_RECOMMEND_PRESETS).optional(),
  prompt: z.string().trim().max(120, '條件最多 120 字').optional(),
  count: z.number().int().min(1).max(8).optional(),
  refresh: z.boolean().optional(),
  excludeTitles: z.array(z.string().trim().max(100)).max(40).optional(),
  turnstileToken: z.string().trim().max(4096).optional(),
});
export type MusicRecommendRequest = z.infer<typeof MusicRecommendRequestSchema>;

export const MusicRecommendationSchema = z.object({
  videoId: z.string().min(6).max(20),
  title: z.string(),
  channel: z.string(),
  thumbnail: z.string(),
  reason: z.string(),
  source: z.enum(['youtube', 'history']),
  durationSec: z.number().int().min(0).optional(),
});
export type MusicRecommendation = z.infer<typeof MusicRecommendationSchema>;

export const MusicUserLeaderSchema = z.object({
  userId: z.string(),
  displayName: z.string(),
  pictureUrl: z.string(),
  requestCount: z.number().int().min(0),
});
export type MusicUserLeader = z.infer<typeof MusicUserLeaderSchema>;

export const MusicSongLeaderSchema = z.object({
  videoId: z.string(),
  title: z.string(),
  channel: z.string(),
  thumbnail: z.string(),
  requestCount: z.number().int().min(0),
});
export type MusicSongLeader = z.infer<typeof MusicSongLeaderSchema>;

export const MusicBannedUserSchema = z.object({
  userId: z.string(),
  displayName: z.string(),
  pictureUrl: z.string(),
  bannedUntil: z.number().int().positive(),
});
export type MusicBannedUser = z.infer<typeof MusicBannedUserSchema>;

export const MusicRequestCreateSchema = z.object({
  url: z.string().trim().min(6, '請貼上 YouTube 網址或影片 ID').max(300, '網址過長'),
});
export type MusicRequestCreate = z.infer<typeof MusicRequestCreateSchema>;

export const MusicReorderRequestSchema = z.object({
  orderedIds: z.array(z.number().int().positive()).min(1).max(200),
});
export type MusicReorderRequest = z.infer<typeof MusicReorderRequestSchema>;

export const MusicSettingsUpdateSchema = z.object({
  skipThreshold: z.number().int().min(1).max(30).optional(),
  voteTimeoutSec: z.number().int().min(15).max(300).optional(),
  volume: z.number().int().min(0).max(100).optional(),
});
export type MusicSettingsUpdate = z.infer<typeof MusicSettingsUpdateSchema>;

export const MusicBanUserRequestSchema = z.object({
  userId: z.string().trim().min(1, '請提供使用者 ID').max(120),
  displayName: z.string().trim().max(80).optional().default(''),
  minutes: z.number().int().min(1).max(10080).optional().default(10),
});
export type MusicBanUserRequest = z.infer<typeof MusicBanUserRequestSchema>;

export const MusicBannedWordRequestSchema = z.object({
  word: z.string().trim().min(1, '請輸入違禁詞').max(40, '違禁詞過長'),
});
export type MusicBannedWordRequest = z.infer<typeof MusicBannedWordRequestSchema>;

export const MusicStateResponseSchema = z.object({
  success: z.literal(true),
  unchanged: z.boolean().optional(),
  data: z.object({
    version: z.number().int().min(1),
    settings: MusicSettingsSchema,
    queue: z.array(MusicQueueItemSchema).optional(),
    canControl: z.boolean().optional(),
    isAdmin: z.boolean().optional(),
    searchConfigured: z.boolean().optional(),
  }),
});
export type MusicStateResponse = z.infer<typeof MusicStateResponseSchema>;

export const MusicQrResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    token: z.string().min(1),
    expiresAt: z.number().int().positive(),
    expiresInMs: z.number().int().nonnegative(),
    rotateSec: z.number().int().positive(),
  }),
});
export type MusicQrResponse = z.infer<typeof MusicQrResponseSchema>;


