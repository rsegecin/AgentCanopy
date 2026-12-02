import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ClipboardEvent, KeyboardEvent } from 'react';
import {
  ImageMediaTypeSchema,
  MAX_IMAGE_BYTES,
  MODES,
  delegateLabel,
  parseModelChoice,
  protectedEditsPhrase,
  stillAsksList,
} from '../../../shared';
import type { Mode, ModelInfo, ProviderStatus } from '../../../shared';
import { Icon, IconButton } from '../../app/components';
import { useApp, usePost } from '../../app/context';
import { useFocusRecovery } from '../../app/focus';
import { useViewState } from '../../app/store';
import { isTurnRunning } from '../../app/turns';
import { NEW_CONVERSATION_KEY, useUi } from '../../app/ui-state';
import { LOCK_HINT } from '../plan/lock-hint';
import { chooseConversationMode } from './mode-choice';
import { AttachmentChip } from './AttachmentChip';
import { pastedImage, toBase64 } from './paste-image';
import { ReferencePicker, useReferencePicker } from './reference-picker';

const MODE_INFO: Record<Mode, { label: string; description: string }> = {
  ask: { label: 'Ask', description: 'Read-only. Ask about your code; nothing is changed.' },
  plan: { label: 'Plan', description: 'Read-only. Build a plan to review before any change.' },
  agent: { label: 'Agent', description: 'Can edit files and run tools, with your approval.' },
};

const MAX_DRAFT = 200_000;

/** The entry shown for a current model the list does not have: a delegate choice reads as one. */
function unlistedModelOption(model: string, models: ModelInfo[]): ModelInfo {
  const choice = parseModelChoice(model);
  if (!choice.delegate) return { id: model, label: model, custom: true };
  const base = models.find((m) => m.id === choice.model)?.label ?? choice.model;
  return { id: model, label: delegateLabel(base), custom: true };
}

const CONFIG_BLOCK_HINT =
  'Keep or revert the configuration changes below the chat before sending in Agent mode.';
const QUEUED_HINT = 'A message is already queued. Edit or remove it first.';
const ASIDE_RUNNING_HINT = 'A side question is already running. Wait for it or stop it.';
const ASIDE_OF_ASIDE_HINT = 'Wait for the answer or stop it.';
const LOCK_RUNNING_HINT = 'The lock can be changed when the turn ends.';
const AUTO_RUNNING_HINT = 'Auto can be turned on when the turn ends.';
const ASIDE_NOTE = 'Asked as a side question: the agent keeps working and does not see it.';

interface Blocker {
  message: string;
  details: string[];
  signIn: boolean;
}

/** Why the composer cannot send right now, or null when it can. */
function findBlocker(
  trusted: boolean,
  folderCount: number,
  provider: ProviderStatus | null,
): Blocker | null {
  if (!trusted) {
    return {
      message:
        'This workspace is not trusted, so agents are turned off. Trust the workspace to send messages.',
      details: [],
      signIn: false,
    };
  }
  if (folderCount === 0) {
    return { message: 'Open a folder to start a conversation.', details: [], signIn: false };
  }
  if (provider === null) {
    return { message: 'Checking the provider…', details: [], signIn: false };
  }
  const name = provider.displayName;
  if (!provider.installed) {
    return { message: `${name} is not installed.`, details: provider.problems, signIn: false };
  }
  if (!provider.meetsMinimum) {
    const found = provider.version ? ` ${provider.version}` : '';
    return {
      message: `${name}${found} is older than the minimum supported version ${provider.minimumVersion}. Update it to continue.`,
      details: provider.problems,
      signIn: false,
    };
  }
  if (provider.auth === 'signed-out') {
    return {
      message: `You are signed out of ${name}. Sign in to send messages.`,
      details: provider.problems,
      signIn: true,
    };
  }
  return null;
}

const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
/** From here every request re-reads enough that compacting or a new conversation is worth it. */
const HEAVY_CONTEXT_TOKENS = 150_000;
const COMPACT_TITLE =
  'Context: what Claude re-reads on every request. Click to compact it into a summary (as /compact). ' +
  'Type /clear to start a new conversation.';

/** 3842 → "4K", 1000000 → "1M". */
export function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${Math.round(tokens / 100_000) / 10}M`;
  return `${Math.max(1, Math.round(tokens / 1000))}K`;
}

export function Composer() {
  const { ui, store } = useApp();
  const post = usePost();
  const trusted = useViewState((s) => s.trusted);
  const folderCount = useViewState((s) => s.folders.length);
  const provider = useViewState((s) => s.provider);
  const models = useViewState((s) => s.models);
  const defaults = useViewState((s) => s.defaults);
  const meta = useViewState((s) => s.active?.meta);
  const attachments = useViewState((s) => s.draftAttachments);
  const hasPlan = useViewState((s) => s.active?.plan != null);
  const hasPendingPrompt = useViewState(
    (s) =>
      s.active !== null &&
      (s.active.prompts.some((p) => p.state === 'pending') ||
        s.active.asides.some((a) => a.prompts.some((p) => p.state === 'pending'))),
  );
  const turns = useViewState((s) => s.active?.turns);
  // The latest turn that reported its context size; a compact turn reports the size after it.
  const context = useViewState(
    (s) => s.active?.turns.findLast((t) => t.usage?.contextTokens !== undefined)?.usage,
  );
  const configPending = useViewState((s) => s.review.configChanges.length > 0);
  const hasQueued = useViewState((s) => s.active?.queued != null);
  const autoOffered = useViewState((s) => s.agentAuto.offered);
  const autoCommands = useViewState((s) => s.agentAuto.commands);
  const protectedEdits = useViewState((s) => s.policySettings.protectedEdits);
  const draftAuto = useViewState((s) => s.draftAgentAuto);
  const asideRunning = useViewState(
    (s) =>
      s.active?.asides.some((a) => a.status === 'running' || a.status === 'preparing') ?? false,
  );

  const conversationId = meta?.id;
  const draftKey = conversationId ?? NEW_CONVERSATION_KEY;
  const draft = useUi((s) => s.drafts[draftKey] ?? '');
  const newMode = useUi((s) => s.newMode);
  const newModel = useUi((s) => s.newModel);
  const modeOverride = useUi((s) =>
    conversationId !== undefined ? s.sendMode[conversationId] : undefined,
  );

  const running = isTurnRunning(turns);
  const blocker = findBlocker(trusted, folderCount, provider);

  // The one mode the composer shows and sends in. In an open conversation it is the user's choice made
  // while a turn ran (the host refuses to change the conversation's mode then), else the conversation's.
  const mode: Mode = meta !== undefined ? (modeOverride ?? meta.mode) : (newMode ?? defaults.mode);
  const storedMode = meta?.mode;
  // The host sets the conversation's mode when a turn of that mode starts: the choice has arrived.
  useEffect(() => {
    if (conversationId !== undefined && modeOverride !== undefined && modeOverride === storedMode) {
      ui.clearSendMode(conversationId);
    }
  }, [ui, conversationId, modeOverride, storedMode]);
  const model = meta?.model ?? newModel ?? defaults.model;
  const modelOptions = models.some((m) => m.id === model)
    ? models
    : [...models, unlistedModelOption(model, models)];
  const selectedModel = modelOptions.find((m) => m.id === model);

  // Only sending in Agent mode waits for the decision: typing, attaching and switching mode do not.
  const configBlocked = configPending && mode === 'agent';
  // Never post a send the host will refuse for a reason the view state shows: the draft would be
  // cleared for a message that does not go. The host queues one Agent or Plan message per
  // conversation, answers an Ask send while a turn runs as a side question (one at a time, and not
  // from a side question), and accepts an ordinary send when no turn runs (a message held after Stop
  // stays queued behind that new turn).
  const queuedBlocked = hasQueued && running && mode !== 'ask';
  const askWhileRunning = running && mode === 'ask';
  const asideOfAside = askWhileRunning && meta?.aside !== undefined;
  const asideBlocked = askWhileRunning && asideRunning;
  // One hint at a time, the most basic reason first.
  const hint: 'config' | 'queued' | 'aside-of-aside' | 'aside-running' | null =
    blocker !== null
      ? null
      : configBlocked
        ? 'config'
        : queuedBlocked
          ? 'queued'
          : asideOfAside
            ? 'aside-of-aside'
            : asideBlocked
              ? 'aside-running'
              : null;
  // Sending in Ask mode while a turn runs is allowed: say what will happen to the question.
  const asideNote = blocker === null && hint === null && askWhileRunning;
  const sendBlocked = blocker !== null || hint !== null;
  const textarea = useRef<HTMLTextAreaElement>(null);
  const form = useRef<HTMLFormElement>(null);
  // Stop appears next to Send while a turn runs and goes away when it ends, and Send is disabled once
  // its draft is sent: keep focus in the composer when the focused button goes.
  useFocusRecovery(form, { fallback: 'textarea' });
  const stopButton = useRef<HTMLButtonElement>(null);
  const radioName = useId();
  const noticeId = useId();
  const configHintId = useId();
  const queuedHintId = useId();
  const asideHintId = useId();
  const asideNoteId = useId();
  const lockReasonId = useId();
  const autoReasonId = useId();

  const picker = useReferencePicker({
    draft,
    draftKey,
    setDraft: (text) => {
      ui.setDraft(draftKey, text);
    },
    textarea,
  });

  // Grow with the content, up to the CSS max-height (about 12 lines).
  useLayoutEffect(() => {
    const el = textarea.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${String(el.scrollHeight)}px`;
  }, [draft]);

  useEffect(() => {
    return store.onEvent((event) => {
      if (event.kind === 'focus-composer') textarea.current?.focus();
      else if (event.kind === 'prefill-composer') {
        // The App writes the draft, from the conversation that is current when the event arrives.
        textarea.current?.focus();
      }
    });
  }, [store]);

  // Images being read from a paste. Send waits for them, so the message does not leave without its image.
  const [pendingPastes, setPendingPastes] = useState(0);
  const [pasteProblem, setPasteProblem] = useState<string | null>(null);

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const file = pastedImage(event.clipboardData);
    const mediaType = ImageMediaTypeSchema.safeParse(file?.type);
    if (!file || !mediaType.success) return;
    event.preventDefault();
    if (file.size > MAX_IMAGE_BYTES) {
      setPasteProblem('The image is larger than 5 MB.');
      return;
    }
    setPendingPastes((n) => n + 1);
    void (async () => {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        post({ type: 'context.pasteImage', mediaType: mediaType.data, data: toBase64(bytes) });
        setPasteProblem(null);
      } catch {
        setPasteProblem('The image could not be read.');
      } finally {
        setPendingPastes((n) => n - 1);
      }
    })();
  };

  const send = () => {
    const text = draft.trim();
    if (sendBlocked || text === '' || pendingPastes > 0) return;
    setPasteProblem(null);
    post({
      type: 'turn.send',
      ...(conversationId !== undefined ? { conversationId } : {}),
      text,
      mode,
      model: model === '' ? 'default' : model,
    });
    ui.setDraft(draftKey, '');
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (picker.onKeyDown(event)) return;
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      send();
    } else if (event.key === 'Escape' && running) {
      event.preventDefault();
      stopButton.current?.focus();
    }
  };

  const changeMode = (next: Mode) => {
    if (conversationId === undefined) {
      ui.setNewMode(next);
    } else if (meta !== undefined) {
      chooseConversationMode(ui, post, meta.id, meta.mode, running, next);
    }
  };

  const changeModel = (next: string) => {
    if (conversationId !== undefined) {
      post({ type: 'conversation.setModel', conversationId, model: next });
    } else ui.setNewModel(next);
  };

  const planLocked = meta?.planLocked === true;
  const planHint =
    mode === 'plan'
      ? planLocked
        ? 'The plan is locked. The agent can only answer questions about it.'
        : 'The agent may revise the plan.'
      : mode === 'ask'
        ? 'The plan is attached read-only.'
        : null;

  // Auto: the open conversation's flag (on only when exactly true), or this view's draft flag when no
  // conversation is open. The switch moves only when the host's state does: the host opens a native
  // dialog for ON and the user may decline. Turning it on while a turn runs is impossible on the host.
  const autoOn = meta !== undefined ? meta.agentAuto === true : draftAuto;
  const showAuto = autoOffered && (mode === 'agent' || autoOn);
  // Only ON is blocked; OFF is always possible, also while a turn runs.
  const autoDisabled = !autoOn && (running || blocker !== null);
  const autoDescribedBy = autoDisabled
    ? [running ? autoReasonId : null, blocker !== null ? noticeId : null]
        .filter((id) => id !== null)
        .join(' ')
    : undefined;
  const autoHint = !autoOn
    ? null
    : mode !== 'agent'
      ? "Auto is on for this conversation's Agent turns."
      : autoCommands
        ? 'Auto is on: commands and edits in this folder run without asking.'
        : 'Auto is on: edits in this folder run without asking. Commands still ask.';
  // With Auto on, the Agent description must not say "with your approval": it would contradict the hint.
  const modeDescription = (value: Mode): string =>
    value === 'agent' && autoOn
      ? autoCommands
        ? `Can edit files and run commands. ${capitalize(
            stillAsksList([protectedEditsPhrase(protectedEdits), 'anything outside the folder']),
          )} still ${protectedEdits === 'none' ? 'asks' : 'ask'}.`
        : `Can edit files. ${capitalize(
            stillAsksList([
              'commands',
              protectedEditsPhrase(protectedEdits),
              'anything outside the folder',
            ]),
          )} still ask.`
      : MODE_INFO[value].description;

  const textareaDescription =
    blocker !== null
      ? noticeId
      : hint === 'config'
        ? configHintId
        : hint === 'queued'
          ? queuedHintId
          : hint === 'aside-of-aside' || hint === 'aside-running'
            ? asideHintId
            : asideNote
              ? asideNoteId
              : undefined;
  const contextTarget = conversationId !== undefined ? { conversationId } : {};
  const contextDisabled = blocker !== null;

  const imageWithoutText =
    draft.trim() === '' && attachments.some((attachment) => attachment.kind === 'image');
  const attachmentStatus =
    pasteProblem ?? (imageWithoutText ? 'Add a message to send with the image.' : null);

  return (
    <form
      ref={form}
      tabIndex={-1}
      className="composer"
      aria-label="Message composer"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <div className="column">
        {blocker !== null && (
          <div className="composer-notice" id={noticeId} role="status">
            <Icon name="info" />
            <div>
              <p>{blocker.message}</p>
              {blocker.details.length > 0 && (
                <ul>
                  {blocker.details.map((detail, index) => (
                    <li key={index}>{detail}</li>
                  ))}
                </ul>
              )}
              {blocker.signIn && (
                <button
                  type="button"
                  className="button"
                  onClick={() => {
                    post({ type: 'provider.signIn' });
                  }}
                >
                  Sign in
                </button>
              )}
            </div>
          </div>
        )}

        {hint === 'config' && (
          <p className="composer-note composer-note--warning">
            <Icon name="warning" />
            <span id={configHintId} role="status">
              {CONFIG_BLOCK_HINT}
            </span>
          </p>
        )}

        {hint === 'queued' && (
          <p className="composer-note">
            <Icon name="info" />
            <span id={queuedHintId} role="status">
              {QUEUED_HINT}
            </span>
          </p>
        )}

        {(hint === 'aside-of-aside' || hint === 'aside-running') && (
          <p className="composer-note">
            <Icon name="info" />
            <span id={asideHintId} role="status">
              {hint === 'aside-of-aside' ? ASIDE_OF_ASIDE_HINT : ASIDE_RUNNING_HINT}
            </span>
          </p>
        )}

        {asideNote && (
          <p className="composer-note">
            <Icon name="comment" />
            <span id={asideNoteId}>{ASIDE_NOTE}</span>
          </p>
        )}

        {hasPendingPrompt && (
          <p className="composer-note">
            <Icon name="comment-discussion" />
            <span>The agent is waiting for your answer above.</span>
          </p>
        )}

        {attachmentStatus !== null && (
          <p className="composer-note">
            <Icon name="info" />
            <span role="status">{attachmentStatus}</span>
          </p>
        )}

        {attachments.length > 0 && (
          <ul className="chips" aria-label="Attached context">
            {attachments.map((attachment, index) => (
              <AttachmentChip
                key={
                  attachment.kind === 'image'
                    ? `image:${attachment.id}:${String(index)}`
                    : `${attachment.kind}:${attachment.path}:${String(index)}`
                }
                attachment={attachment}
                onRemove={() => {
                  post({ type: 'context.remove', ...contextTarget, attachment });
                }}
              />
            ))}
          </ul>
        )}

        <div className="composer-input-wrap">
          {picker.view && <ReferencePicker {...picker.view} />}
          <textarea
            ref={textarea}
            className="composer-input"
            rows={2}
            aria-label="Message"
            aria-describedby={textareaDescription}
            {...picker.inputProps}
            placeholder={running ? 'The agent is working. Type your next message…' : 'Message'}
            maxLength={MAX_DRAFT}
            disabled={blocker !== null}
            value={draft}
            onChange={(event) => {
              ui.setDraft(draftKey, event.target.value);
              picker.onTextChange(event.target.value, event.target.selectionStart);
            }}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onKeyUp={(event) => {
              picker.onCaretMove(event.currentTarget.selectionStart);
            }}
            onClick={(event) => {
              picker.onCaretMove(event.currentTarget.selectionStart);
            }}
            onSelect={(event) => {
              picker.onCaretMove(event.currentTarget.selectionStart);
            }}
            onBlur={picker.onBlur}
          />
        </div>

        <div className="composer-modes">
          <div className="segmented" role="radiogroup" aria-label="Mode">
            {MODES.map((value) => (
              <label key={value} className="segmented-option">
                <input
                  type="radio"
                  name={radioName}
                  value={value}
                  checked={mode === value}
                  aria-describedby={`${radioName}-${value}`}
                  onChange={() => {
                    changeMode(value);
                  }}
                />
                <span>{MODE_INFO[value].label}</span>
              </label>
            ))}
          </div>
          {hasPlan && mode === 'plan' && conversationId !== undefined && (
            <button
              type="button"
              className={`button button--secondary plan-lock${planLocked ? ' plan-lock--on' : ''}`}
              aria-pressed={planLocked}
              title={LOCK_HINT}
              disabled={running}
              aria-describedby={running ? lockReasonId : undefined}
              onClick={() => {
                if (running) return;
                post({ type: 'plan.setLocked', conversationId, locked: !planLocked });
              }}
            >
              <Icon name={planLocked ? 'lock' : 'unlock'} />
              <span>Lock plan</span>
            </button>
          )}
          {showAuto && (
            <button
              type="button"
              className={`button button--secondary auto-switch${autoOn ? ' auto-switch--on' : ''}`}
              aria-pressed={autoOn}
              disabled={autoDisabled}
              aria-describedby={autoDescribedBy}
              onClick={() => {
                if (autoDisabled) return;
                post({
                  type: 'conversation.setAuto',
                  ...(conversationId !== undefined ? { conversationId } : {}),
                  on: !autoOn,
                });
              }}
            >
              <Icon name={autoOn ? 'pass-filled' : 'circle-large-outline'} />
              <span>Auto</span>
            </button>
          )}
          {MODES.map((value) => (
            <span
              key={value}
              id={`${radioName}-${value}`}
              className="mode-description"
              hidden={mode !== value}
            >
              {modeDescription(value)}
            </span>
          ))}
        </div>

        {hasPlan && planHint !== null && <p className="composer-hint muted">{planHint}</p>}
        {hasPlan && mode === 'plan' && conversationId !== undefined && running && (
          <p id={lockReasonId} className="composer-hint muted">
            {LOCK_RUNNING_HINT}
          </p>
        )}

        {showAuto && autoHint !== null && <p className="composer-hint muted">{autoHint}</p>}
        {showAuto && !autoOn && running && (
          <p id={autoReasonId} className="composer-hint muted">
            {AUTO_RUNNING_HINT}
          </p>
        )}

        <div className="composer-bar">
          <label className="select-label">
            <span className="visually-hidden">Model</span>
            <select
              value={model}
              title={selectedModel?.resolved}
              onChange={(event) => {
                changeModel(event.target.value);
              }}
            >
              {modelOptions.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>

          <div className="composer-context" role="group" aria-label="Add context">
            <IconButton
              icon="file-add"
              label="Add a file"
              disabled={contextDisabled}
              aria-describedby={contextDisabled ? noticeId : undefined}
              onClick={() => {
                post({ type: 'context.pick', ...contextTarget, what: 'file' });
              }}
            />
            <IconButton
              icon="new-folder"
              label="Add a folder"
              disabled={contextDisabled}
              aria-describedby={contextDisabled ? noticeId : undefined}
              onClick={() => {
                post({ type: 'context.pick', ...contextTarget, what: 'folder' });
              }}
            />
            <IconButton
              icon="selection"
              label="Add the editor selection"
              disabled={contextDisabled}
              aria-describedby={contextDisabled ? noticeId : undefined}
              onClick={() => {
                post({ type: 'context.addSelection', ...contextTarget });
              }}
            />
            <IconButton
              icon="warning"
              label="Add problems (diagnostics)"
              disabled={contextDisabled}
              aria-describedby={contextDisabled ? noticeId : undefined}
              onClick={() => {
                post({ type: 'context.addDiagnostics', ...contextTarget });
              }}
            />
          </div>

          {context?.contextTokens !== undefined && meta?.sessionId !== undefined && (
            <button
              type="button"
              className={`composer-meter${context.contextTokens >= HEAVY_CONTEXT_TOKENS ? ' composer-meter--heavy' : ''}`}
              disabled={running || blocker !== null}
              title={COMPACT_TITLE}
              aria-label={`Context: about ${formatTokens(context.contextTokens)} tokens${
                context.contextWindow !== undefined
                  ? ` of ${formatTokens(context.contextWindow)}`
                  : ''
              }. Compact the conversation`}
              onClick={() => {
                post({
                  type: 'turn.send',
                  conversationId: meta.id,
                  text: '/compact',
                  mode,
                  model: model === '' ? 'default' : model,
                });
              }}
            >
              <Icon name="fold" />
              <span>
                {formatTokens(context.contextTokens)}
                {context.contextWindow !== undefined && ` / ${formatTokens(context.contextWindow)}`}
              </span>
            </button>
          )}

          <div className="composer-actions">
            {running && conversationId !== undefined && (
              <button
                ref={stopButton}
                type="button"
                className="button button--stop"
                onClick={() => {
                  post({ type: 'turn.cancel', conversationId });
                }}
              >
                <Icon name="debug-stop" />
                <span>Stop</span>
              </button>
            )}
            <button
              type="submit"
              className="button"
              disabled={sendBlocked || draft.trim() === '' || pendingPastes > 0}
              aria-describedby={textareaDescription}
            >
              <Icon name="send" />
              <span>Send</span>
            </button>
          </div>
        </div>
      </div>
    </form>
  );
}
