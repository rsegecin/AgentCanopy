import { afterEach, describe, expect, it } from 'vitest';
import { initEvent } from '../../../test/fake-cli';
import type { AssistantMessage } from '../../shared';
import { chatCommand } from './controller';
import { TEXT, compactedNotice } from './text';
import {
  createHarness,
  resultStep,
  sendAndFinish,
  stateEvent,
  textScenario,
  until,
  type Harness,
  type HarnessOptions,
  type ScenarioSpec,
} from './test-support';

const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.dispose();
});

async function harness(options: HarnessOptions): Promise<Harness> {
  const h = await createHarness(options);
  harnesses.push(h);
  return h;
}

const text = (answer: string): ScenarioSpec => ({ record: true, scenario: textScenario(answer) });

/** What Claude Code prints for `/compact`: no model output, a boundary with the sizes, a result. */
const compacting: ScenarioSpec = {
  record: true,
  scenario: {
    steps: [
      stateEvent('running'),
      { emit: { type: 'system', subtype: 'status', status: 'compacting', session_id: '$SESSION' } },
      initEvent(),
      {
        emit: {
          type: 'system',
          subtype: 'compact_boundary',
          session_id: '$SESSION',
          compact_metadata: { trigger: 'manual', pre_tokens: 120_400, post_tokens: 3_842 },
        },
      },
      ...resultStep('', {
        num_turns: 0,
        usage: {
          input_tokens: 0,
          output_tokens: 0,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      }),
    ],
  },
};

function notices(messages: readonly { role: string }[]): string[] {
  return messages
    .filter((m): m is AssistantMessage => m.role === 'assistant')
    .flatMap((m) => m.parts.flatMap((part) => (part.kind === 'notice' ? [part.text] : [])));
}

describe('chatCommand', () => {
  it('knows /clear and /compact with optional focus, and nothing else', () => {
    expect(chatCommand('/clear')).toEqual({ kind: 'clear' });
    expect(chatCommand('  /clear \n')).toEqual({ kind: 'clear' });
    expect(chatCommand('/clear everything')).toBeUndefined();
    expect(chatCommand('/compact')).toEqual({ kind: 'compact', focus: '' });
    expect(chatCommand('/compact keep the API decisions\nand the open bugs')).toEqual({
      kind: 'compact',
      focus: 'keep the API decisions\nand the open bugs',
    });
    expect(chatCommand('/compacting')).toBeUndefined();
    expect(chatCommand('please /compact')).toBeUndefined();
    expect(chatCommand('/review')).toBeUndefined();
  });
});

describe('/compact', () => {
  it('sends the command alone on the same session, with slash commands allowed, and reports the sizes', async () => {
    const h = await harness({ sequence: [text('first answer'), compacting] });
    const view = h.attach();
    await sendAndFinish(h, view, 'look around');
    const session = view.active().meta.sessionId;

    const turn = await sendAndFinish(h, view, '/compact keep the decisions');
    expect(turn.status).toBe('completed');
    const { argv, stdin } = await h.record(1);
    expect(stdin).toBe('/compact keep the decisions');
    expect(argv[argv.indexOf('--resume') + 1]).toBe(session);
    expect(argv).not.toContain('--disable-slash-commands');
    // An ordinary Ask turn still has slash commands off.
    expect((await h.record(0)).argv).toContain('--disable-slash-commands');
    expect(view.active().meta.sessionId).toBe(session);

    const notice = compactedNotice({ trigger: 'manual', preTokens: 120_400, postTokens: 3_842 });
    expect(notice).toContain('about 120K tokens of context became 4K');
    expect(notices(view.active().messages)).toContain(notice);
    expect(turn.usage?.contextTokens).toBe(3_842);
    view.expectMirror();
  });

  it('is refused before the conversation has a session', async () => {
    const h = await harness({ sequence: [text('unused')] });
    const view = h.attach();
    view.send({ type: 'turn.send', text: '/compact', mode: 'ask', model: 'default' });
    await until('the refusal', () => view.toasts.some((t) => t.text === TEXT.nothingToCompact));
    expect(h.requests).toHaveLength(0);
  });
});

describe('/clear', () => {
  it('opens a new conversation and sends nothing', async () => {
    const h = await harness({ sequence: [text('first answer')] });
    const view = h.attach();
    await sendAndFinish(h, view, 'look around');
    const before = view.active().meta.id;
    view.send({
      type: 'turn.send',
      conversationId: before,
      text: '/clear',
      mode: 'ask',
      model: 'default',
    });
    await until('the draft', () => view.state?.active === null);
    expect(h.requests).toHaveLength(1);
  });
});
