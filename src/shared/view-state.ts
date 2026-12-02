import * as z from 'zod';
import {
  AsideAnchorSchema,
  AttachmentSchema,
  ConversationMetaSchema,
  ConversationSummarySchema,
  MessagePartSchema,
  MessageSchema,
  TurnSchema,
  TurnStatusSchema,
} from './conversation';
import { ConversationIdSchema, FolderKeySchema, RelPathSchema, TimestampSchema } from './ids';
import { ModeSchema } from './modes';
import { FolderPermissionsSchema, PolicySettingsSchema } from './permissions';
import { PlanDocSchema } from './plan';
import { PromptSchema } from './prompts';
import { ModelInfoSchema, ProviderStatusSchema } from './provider-status';
import {
  CheckpointSummarySchema,
  ConfigChangeSchema,
  RestorePreviewSchema,
  ReviewEntrySchema,
} from './workspace';

/**
 * A message the user sent while a turn was running in the conversation. The host sends it when that
 * turn has ended as completed; after a stop or an error it waits for the user. Kept in memory only.
 */
export const QueuedMessageSchema = z.object({
  text: z.string().min(1),
  mode: ModeSchema,
  model: z.string(),
  attachments: z.array(AttachmentSchema),
  queuedAt: TimestampSchema,
});
export type QueuedMessage = z.infer<typeof QueuedMessageSchema>;

/**
 * A side question of the open conversation, as its card shows it: the question and the answer of the
 * one turn that asked it. The host keeps it in step with the branch that holds it.
 */
export const AsideSchema = z.object({
  /** The branch that holds the side question. Stop and "Open as conversation" act on it. */
  conversationId: ConversationIdSchema,
  anchor: AsideAnchorSchema,
  question: z.string(),
  /** The answer so far, in order. Grows while the side question's turn streams. */
  parts: z.array(MessagePartSchema),
  /** The prompts of that turn; a `prompt` part of `parts` refers to one of these. */
  prompts: z.array(PromptSchema),
  status: TurnStatusSchema,
  /** Plain-language error when the turn failed. */
  error: z.string().optional(),
});
export type Aside = z.infer<typeof AsideSchema>;

export const ActiveConversationSchema = z.object({
  meta: ConversationMetaSchema,
  turns: z.array(TurnSchema),
  /** In order. The last assistant message grows while a turn is streaming. */
  messages: z.array(MessageSchema),
  prompts: z.array(PromptSchema),
  plan: PlanDocSchema.nullable(),
  /** One-line description of what the turn is doing, while one runs. */
  activity: z.string().nullable(),
  /** The message waiting for the running turn to end, if there is one. At most one per conversation. */
  queued: QueuedMessageSchema.nullable(),
  /** Side questions asked in this conversation, oldest first. */
  asides: z.array(AsideSchema),
});
export type ActiveConversation = z.infer<typeof ActiveConversationSchema>;

export const BannerSchema = z.object({
  id: z.string().min(1),
  level: z.enum(['info', 'warning', 'error']),
  text: z.string(),
  /** Optional action button: the host decides what the id does. */
  action: z.object({ id: z.string().min(1), label: z.string().min(1) }).optional(),
  dismissible: z.boolean(),
});
export type Banner = z.infer<typeof BannerSchema>;

export const BaselineStatusSchema = z.object({
  state: z.enum(['idle', 'capturing', 'ready', 'degraded']),
  filesDone: z.number().int().nonnegative(),
  filesTotal: z.number().int().nonnegative(),
  /** Plain-language note when coverage is partial. */
  note: z.string().optional(),
});
export type BaselineStatus = z.infer<typeof BaselineStatusSchema>;

/** Everything a webview needs to render. The host owns it; a view only ever receives it. */
export const ViewStateSchema = z.object({
  trusted: z.boolean(),
  folders: z.array(z.object({ key: FolderKeySchema, name: z.string() })),
  provider: ProviderStatusSchema.nullable(),
  models: z.array(ModelInfoSchema),
  defaults: z.object({ mode: ModeSchema, model: z.string() }),
  /** What the settings allow of Agent mode's Auto switch. The same in every view. */
  agentAuto: z.object({
    /** The switch is offered at all (`agentCanopy.agent.auto.enabled`). */
    offered: z.boolean(),
    /** Auto covers terminal commands. False while `agentCanopy.agent.alwaysAskCommands` is on. */
    commands: z.boolean(),
  }),
  /** The machine-wide settings that shape what asks, for the Permissions view. The same in every view. */
  policySettings: PolicySettingsSchema,
  conversations: z.array(ConversationSummarySchema),
  active: ActiveConversationSchema.nullable(),
  /** Attachments queued for this view's next message, whether or not a conversation exists yet. */
  draftAttachments: z.array(AttachmentSchema),
  /**
   * The user turned Auto on for the conversation this view is about to start. Its first message, in
   * any mode, creates the conversation with Auto on. Gone when the view moves on.
   */
  draftAgentAuto: z.boolean(),
  /** Results of the composer's file search (typing `@`), or null when no search is open. */
  fileSearch: z
    .object({
      query: z.string(),
      results: z.array(z.object({ path: RelPathSchema, kind: z.enum(['file', 'folder']) })),
    })
    .nullable(),
  search: z
    .object({
      query: z.string(),
      results: z.array(
        z.object({ conversationId: ConversationIdSchema, title: z.string(), snippet: z.string() }),
      ),
    })
    .nullable(),
  review: z.object({
    entries: z.array(ReviewEntrySchema),
    configChanges: z.array(ConfigChangeSchema),
    /**
     * An Agent turn is running in this view's folder. File changes cannot be accepted or rejected
     * meanwhile, so the view hides those actions. Configuration changes stay decidable.
     */
    busy: z.boolean(),
  }),
  checkpoints: z.array(CheckpointSummarySchema),
  restorePreview: RestorePreviewSchema.nullable(),
  baseline: BaselineStatusSchema,
  /** The switches and saved permissions of the folder this view shows. */
  permissions: FolderPermissionsSchema,
  banners: z.array(BannerSchema),
});
export type ViewState = z.infer<typeof ViewStateSchema>;

export const EMPTY_VIEW_STATE: ViewState = {
  trusted: false,
  folders: [],
  provider: null,
  models: [],
  defaults: { mode: 'ask', model: 'fable+delegate' },
  agentAuto: { offered: false, commands: false },
  policySettings: {
    editApproval: 'auto',
    protectedEdits: 'git-env',
    alwaysAskCommands: false,
    askWebTools: false,
    autoOffered: false,
    autoWebTools: false,
    sandbox: false,
  },
  conversations: [],
  active: null,
  draftAttachments: [],
  draftAgentAuto: false,
  fileSearch: null,
  search: null,
  review: { entries: [], configChanges: [], busy: false },
  checkpoints: [],
  restorePreview: null,
  baseline: { state: 'idle', filesDone: 0, filesTotal: 0 },
  permissions: { folder: null, switches: [], saved: [] },
  banners: [],
};
