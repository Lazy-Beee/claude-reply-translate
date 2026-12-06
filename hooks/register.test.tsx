import { expect, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import { fingerprint } from './register'

const WORKING = 'Let me read the config file first.'
const FINAL_EN = 'All done. The fix is in `src/app.ts`, and the tests pass.'
const FINAL_ZH = '已经改好了，修复在 `src/app.ts` 里，测试都通过了。'
const FINAL_JA = '修正が完了しました。変更は `src/app.ts` にあります。'

type Block = { type: string; [field: string]: unknown }
type Message = { role: 'user' | 'assistant'; content: Block[] }

const MESSAGES: Message[] = [
  { role: 'user', content: [{ type: 'text', text: 'Fix the bug' }] },
  {
    role: 'assistant',
    content: [
      { type: 'text', text: WORKING },
      { type: 'tool_use', id: 't1', name: 'Read', input: {} },
    ],
  },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] },
  { role: 'assistant', content: [{ type: 'text', text: FINAL_EN }] },
  { role: 'user', content: [{ type: 'text', text: '用中文说' }] },
  { role: 'assistant', content: [{ type: 'text', text: FINAL_ZH }] },
  { role: 'user', content: [{ type: 'text', text: '日本語で' }] },
  { role: 'assistant', content: [{ type: 'text', text: FINAL_JA }] },
]

const USAGE = {
  input_tokens: 1,
  output_tokens: 1,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
}

const reply = (text: string) =>
  ({
    plugin: 'reply-translate',
    component: 'AssistantMessage',
    props: { text, isFirstOfReply: true },
  }) as const

type On = Parameters<TestBody>[1]

// Stands in for the engine: the transcript, the clock, the settings, the
// store, the session's id and the model. The model answers with the language
// it was asked for.
function engine(
  on: On,
  options: {
    messages?: () => Message[]
    language?: string
    answer?: (translation: string) => string
    session?: () => string
  } = {},
) {
  const asked: { prompt: string; system: string }[] = []
  const store = new Map<string, unknown>()
  on('session.messages', () => ({ value: (options.messages ?? (() => MESSAGES))() }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('clock.after', () => ({ value: undefined }))
  on('tool.call', () => ({ result: {} }))
  on('settings.read', () => ({ value: options.language === undefined ? {} : { language: options.language } }))
  on('store.get', (_, e) => ({ value: store.get(e.key) }))
  on('store.set', (_, e) => {
    store.set(e.key, e.value)

    return { value: undefined }
  })
  on('store.delete', (_, e) => {
    store.delete(e.key)

    return { value: undefined }
  })
  on('store.keys', () => ({ value: [...store.keys()] }))
  on('session.id', () => ({ value: (options.session ?? (() => 'session-1'))() }))
  on('model.complete', (_, e) => {
    const system = String(e.system)
    asked.push({ prompt: String(e.prompt), system })
    const text = system.includes('into English') ? 'EN-TEXT' : 'ZH-TEXT'

    // By default it echoes the <reply> wrapper and writes no <translation>
    // tags, as the model sometimes does: the mod strips the wrapper.
    const answer = options.answer ?? (translation => `<reply>\n${translation}\n</reply>`)

    return { value: { isAnswered: true, text: answer(text), usage: USAGE } }
  })
  // The engine draws a reply as `engine: <its text>`, so a test can tell
  // the reply from a translation drawn in its place.
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    const text = 'text' in e.props ? String(e.props.text) : ''

    return <Text>{`${DRAWN}${text}`}</Text>
  })

  return { asked, store }
}

const DRAWN = 'engine: '

type Mounted = Pick<Awaited<ReturnType<Parameters<TestBody>[0]['ui']['mount']>>, 'findAll'>

// The texts the engine draws: the reply's own, or a translation in its place.
async function drawn(ui: Mounted): Promise<string[]> {
  return (await ui.findAll({ type: 'Text', text: /^engine: / })).map(found => String(found.text).slice(DRAWN.length))
}

// A translation as the engine draws it in the reply's place: a mark for what
// it was translated from ends its last line.
const replaced = (text: string, from: string) => `${text} *(translated from ${from})*`

// The name on the button marked as what the reply, or the band, shows now:
// the one checked and not drawn dim.
async function marked(ui: Mounted): Promise<string | undefined> {
  const found = (await ui.findAll({ type: 'Button' })).filter(button => button.props.dimColor !== true)
  const checked = found.filter(button => String(button.props.label).startsWith('✓ '))
  expect(checked).toHaveLength(found.length)

  return found[0] === undefined ? undefined : String(found[0].props.label).slice(2)
}

// The names on the buttons, the check left out.
async function labels(ui: Mounted): Promise<string[]> {
  return (await ui.findAll({ type: 'Button' })).map(button => String(button.props.label).replace(/^✓ /, ''))
}

// The look most tests were written for, before 0.14.0 changed the defaults:
// translations under the reply, buttons on a reply in the main language,
// and the mark at the end of the last line. A test about one of these sets
// it itself, and one test checks the defaults.
const LOOK = { replaceOriginal: false, skipPrimaryReplies: false, markPosition: 'end' }
const using = (options: Record<string, unknown>) => ({ options: { ...LOOK, ...options } })

// Targets as a Chinese reader would set them; the defaults are `auto` and no
// main language.
const CHINESE_READER = using({ languages: 'zh-CN, en' })
const CHINESE_MAIN = using({ languages: 'zh-CN, en', primaryLanguage: 'zh-CN' })

test('an English reply offers Simplified Chinese, translates, hides and shows again', CHINESE_READER, async ($, on) => {
  const { asked, store } = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  for (const surface of ['terminal', 'desktop'] as const) {
    const working = await $.ui.mount({ ...reply(WORKING), surface })
    expect(await working.find({ type: 'Button' })).toBeUndefined()
    await working.unmount()

    const final = await $.ui.mount({ ...reply(FINAL_EN), surface })
    const main = await final.find({ type: 'Button', text: /Simplified Chinese/ })
    expect(main?.props.label).toBe('Simplified Chinese')
    expect(await marked(final)).toBe('Original')
    // The reply is English, so English is not offered.
    expect(await final.find({ type: 'Button', text: /English/ })).toBeUndefined()
    await final.unmount()
  }

  const ui = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
  const main = await ui.find({ type: 'Button', text: /Simplified Chinese/ })
  await ui.press({ key: String(main?.key) })

  expect(asked).toHaveLength(1)
  expect(asked[0]?.prompt).toContain(FINAL_EN)
  expect(asked[0]?.system).toContain('into Simplified Chinese')
  expect((await ui.find({ type: 'Markdown' }))?.text).toBe('ZH-TEXT')
  expect(await ui.find({ type: 'Text', text: /Translation · Simplified Chinese/ })).toBeDefined()
  // By default the translation shows under the reply, which stays.
  expect(await ui.find({ type: 'Text', text: /engine/ })).toBeDefined()

  // Kept for later sessions.
  const kept = store.get(`t:${fingerprint(FINAL_EN)}`) as { texts: Record<string, string> } | undefined
  expect(kept?.texts['zh-Hans']).toBe('ZH-TEXT')

  // The buttons mark what the reply shows, Original or a language, with a
  // check on it.
  expect(await marked(ui)).toBe('Simplified Chinese')
  expect((await ui.find({ type: 'Button', text: /Simplified Chinese/ }))?.props.label).toBe('✓ Simplified Chinese')
  const original = await ui.find({ type: 'Button', text: /^(✓ )?Original$/ })
  await ui.press({ key: String(original?.key) })
  expect(await ui.find({ type: 'Markdown' })).toBeUndefined()
  expect(await marked(ui)).toBe('Original')

  const again = await ui.find({ type: 'Button', text: /Simplified Chinese/ })
  await ui.press({ key: String(again?.key) })
  expect((await ui.find({ type: 'Markdown' }))?.text).toBe('ZH-TEXT')
  expect(await marked(ui)).toBe('Simplified Chinese')
  expect(asked).toHaveLength(1)
  await ui.unmount()
})

test('a Chinese reply offers English; a Japanese one both, and a language seen before costs no call', CHINESE_READER, async ($, on) => {
  const { asked } = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const chinese = await $.ui.mount({ ...reply(FINAL_ZH), surface: 'desktop' })
  expect((await chinese.find({ type: 'Button', text: /English/ }))?.props.label).toBe('English')
  expect(await chinese.find({ type: 'Button', text: /Simplified Chinese/ })).toBeUndefined()
  await chinese.unmount()

  const ui = await $.ui.mount({ ...reply(FINAL_JA), surface: 'desktop' })
  expect((await ui.find({ type: 'Button', text: /Simplified Chinese/ }))?.props.label).toBe('Simplified Chinese')
  const english = await ui.find({ type: 'Button', text: /English/ })
  expect(english?.props.label).toBe('English')

  await ui.press({ key: String(english?.key) })
  expect((await ui.find({ type: 'Markdown' }))?.text).toBe('EN-TEXT')

  const toChinese = await ui.find({ type: 'Button', text: /Simplified Chinese/ })
  await ui.press({ key: String(toChinese?.key) })
  expect((await ui.find({ type: 'Markdown' }))?.text).toBe('ZH-TEXT')
  expect(asked).toHaveLength(2)

  const back = await ui.find({ type: 'Button', text: /English/ })
  await ui.press({ key: String(back?.key) })
  expect((await ui.find({ type: 'Markdown' }))?.text).toBe('EN-TEXT')
  expect(asked).toHaveLength(2)
  await ui.unmount()
})

// With the defaults, the targets follow the button language too.
test("the buttons and the default targets follow Claude Code's language setting", async ($, on) => {
  engine(on, { language: 'chinese' })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
  expect(await labels(ui)).toEqual(['原文', '简体中文'])
  await ui.unmount()
})

test('a translation kept by an earlier session shows without a call', using({}), async ($, on) => {
  const { asked, store } = engine(on)
  store.set(`t:${fingerprint(FINAL_EN)}`, {
    texts: { 'zh-Hans': 'KEPT' },
    language: 'zh-Hans',
    isHidden: false,
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
  expect((await ui.find({ type: 'Markdown' }))?.text).toBe('KEPT')
  expect(asked).toHaveLength(0)
  await ui.unmount()
})

test('with the defaults nothing is translated ahead of time', async ($, on) => {
  let messages = MESSAGES.slice(0, 3)
  const { asked } = engine(on, { messages: () => messages })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  messages = MESSAGES.slice(0, 4)
  await $.turn.complete({ answer: FINAL_EN, durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  const ui = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
  for (let i = 0; i < 20; i++) {
    await ui.find({ type: 'Button' })
  }
  expect(asked).toHaveLength(0)
  await ui.unmount()
})

test('a reply in another language is translated into the main language as its turn ends', CHINESE_MAIN, async ($, on) => {
  let messages = MESSAGES.slice(0, 3)
  const { asked } = engine(on, { messages: () => messages })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  // The English reply ends its turn: translated ahead of time, not shown.
  messages = MESSAGES.slice(0, 4)
  await $.turn.complete({ answer: FINAL_EN, durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  const ui = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
  for (let i = 0; i < 50 && asked.length === 0; i++) {
    await ui.find({ type: 'Button' })
  }
  expect(asked).toHaveLength(1)
  expect(asked[0]?.system).toContain('into Simplified Chinese')
  expect(await ui.find({ type: 'Markdown' })).toBeUndefined()

  // Pressing shows it with no second call.
  const main = await ui.find({ type: 'Button', text: /Simplified Chinese/ })
  expect(main?.props.label).toBe('Simplified Chinese')
  await ui.press({ key: String(main?.key) })
  let shown = await ui.find({ type: 'Markdown' })
  for (let i = 0; i < 50 && shown === undefined; i++) {
    shown = await ui.find({ type: 'Markdown' })
  }
  expect(shown?.text).toBe('ZH-TEXT')
  expect(asked).toHaveLength(1)
  await ui.unmount()

  // A Chinese reply is in the main language already: nothing ahead of time.
  messages = MESSAGES.slice(0, 6)
  await $.turn.complete({ answer: FINAL_ZH, durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' })
  const chinese = await $.ui.mount({ ...reply(FINAL_ZH), surface: 'desktop' })
  for (let i = 0; i < 20; i++) {
    await chinese.find({ type: 'Button' })
  }
  expect(asked).toHaveLength(1)
  await chinese.unmount()
})

test(
  'with autoExpand the main-language translation opens by itself as the turn ends',
  using({ languages: 'zh-CN, en', primaryLanguage: 'zh-CN', autoExpand: true }),
  async ($, on) => {
    let messages = MESSAGES.slice(0, 3)
    const { asked, store } = engine(on, { messages: () => messages })
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

    messages = MESSAGES.slice(0, 4)
    await $.turn.complete({ answer: FINAL_EN, durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    // The translation runs on a timer. Wait until it is kept, on another
    // drawing: in the kit, a write that lands while a drawing is being made
    // can miss its redraw, which this test is not about.
    const key = `t:${fingerprint(FINAL_EN)}`
    const waiting = await $.ui.mount({ ...reply(WORKING), surface: 'desktop' })
    for (let i = 0; i < 200 && !store.has(key); i++) {
      await waiting.find({ type: 'Text' })
    }
    await waiting.unmount()

    // Opened by itself: no press, and the translation shows.
    const ui = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
    expect((await ui.find({ type: 'Markdown' }))?.text).toBe('ZH-TEXT')
    expect(asked).toHaveLength(1)
    expect(await marked(ui)).toBe('Simplified Chinese')
    await ui.unmount()
  },
)

// Seen in use: the model wrote a remark about the text before translating it.
test('a remark the model writes around the <translation> tags is dropped', CHINESE_READER, async ($, on) => {
  const { asked } = engine(on, {
    answer: translation =>
      `The content in <reply> needs to be translated into Simplified Chinese.\n<translation>\n${translation}\n</translation>\nI kept the code unchanged.`,
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
  const main = await ui.find({ type: 'Button', text: /Simplified Chinese/ })
  await ui.press({ key: String(main?.key) })

  expect(asked[0]?.system).toContain('<translation>')
  expect((await ui.find({ type: 'Markdown' }))?.text).toBe('ZH-TEXT')
  await ui.unmount()
})

test('a translation cut off before its closing tag keeps what it has', CHINESE_READER, async ($, on) => {
  engine(on, { answer: translation => `<translation>\n${translation}` })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
  const main = await ui.find({ type: 'Button', text: /Simplified Chinese/ })
  await ui.press({ key: String(main?.key) })

  expect((await ui.find({ type: 'Markdown' }))?.text).toBe('ZH-TEXT')
  await ui.unmount()
})

// The toolbar shows in the flow by default; with alwaysShowButtons off, on
// the desktop it sits in the hover strip, hidden until the pointer is over.
test('the buttons always show by default', CHINESE_READER, async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
  const boxes = await ui.findAll({ type: 'Box' })
  expect(boxes.some(box => box.props.display === 'none')).toBe(false)
  expect(await ui.find({ type: 'Button', text: /Simplified Chinese/ })).toBeDefined()
  await ui.unmount()
})

test(
  'with alwaysShowButtons off the buttons wait for the pointer on the desktop',
  using({ languages: 'zh-CN, en', alwaysShowButtons: false }),
  async ($, on) => {
    engine(on)
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    const ui = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
    // The kit leaves `hover` out of the props it reports, so this checks the
    // hidden bar floating in its strip.
    const boxes = await ui.findAll({ type: 'Box' })
    const hidden = boxes.find(box => box.props.display === 'none')
    expect(hidden?.props.position).toBe('absolute')
    expect(boxes.some(box => box.props.height === 2)).toBe(true)
    expect(await ui.find({ type: 'Button', text: /Simplified Chinese/ })).toBeDefined()
    await ui.unmount()
  },
)

const REPLACING = using({ languages: 'zh-CN, en', primaryLanguage: 'zh-CN', replaceOriginal: true })

test('with replaceOriginal the main-language translation is made and takes the place of the reply, no press', REPLACING, async ($, on) => {
  let messages = MESSAGES.slice(0, 3)
  const { asked, store } = engine(on, { messages: () => messages })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  messages = MESSAGES.slice(0, 4)
  await $.turn.complete({ answer: FINAL_EN, durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  const key = `t:${fingerprint(FINAL_EN)}`
  const waiting = await $.ui.mount({ ...reply(WORKING), surface: 'desktop' })
  for (let i = 0; i < 200 && !store.has(key); i++) {
    await waiting.find({ type: 'Text' })
  }
  await waiting.unmount()

  const ui = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
  expect(asked).toHaveLength(1)
  // The engine draws the translation in the reply's place, in its own style.
  expect(await drawn(ui)).toEqual([replaced('ZH-TEXT', 'English')])
  expect(await ui.find({ type: 'Markdown' })).toBeUndefined()
  expect(await marked(ui)).toBe('Simplified Chinese')
  await ui.unmount()
})

// The defaults since 0.14.0, with a main language and nothing else set: a
// reply in another language is put in it as its turn ends and shown in its
// place, with the mark on a small line of its own, and a reply in the main
// language gets no buttons.
test(
  "by default a translation takes the reply's place, marked below, and a main-language reply has no buttons",
  { options: { languages: 'zh-CN, en', primaryLanguage: 'zh-CN' } },
  async ($, on) => {
    let messages = MESSAGES.slice(0, 3)
    const { asked, store } = engine(on, { messages: () => messages })
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

    messages = MESSAGES.slice(0, 4)
    await $.turn.complete({ answer: FINAL_EN, durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
    const key = `t:${fingerprint(FINAL_EN)}`
    const waiting = await $.ui.mount({ ...reply(WORKING), surface: 'desktop' })
    for (let i = 0; i < 200 && !store.has(key); i++) {
      await waiting.find({ type: 'Text' })
    }
    await waiting.unmount()

    const ui = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
    expect(asked).toHaveLength(1)
    expect(await drawn(ui)).toEqual(['ZH-TEXT'])
    expect(await ui.find({ type: 'Markdown' })).toBeUndefined()
    const mark = await ui.find({ type: 'Text', text: /^Translated from English$/ })
    expect(mark?.props.size).toBe('caption')
    await ui.unmount()

    const chinese = await $.ui.mount({ ...reply(FINAL_ZH), surface: 'desktop' })
    expect(await chinese.find({ type: 'Button' })).toBeUndefined()
    await chinese.unmount()
  },
)

// The reply shows in one language at a time: a translation into another
// language takes its place too, and switching back to the main language
// swaps the one in place.
test('with replaceOriginal a translation into another language takes the place of the reply too', REPLACING, async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...reply(FINAL_JA), surface: 'desktop' })
  const english = await ui.find({ type: 'Button', text: /English/ })
  await ui.press({ key: String(english?.key) })

  expect(await drawn(ui)).toEqual([replaced('EN-TEXT', 'Japanese')])
  expect(await ui.find({ type: 'Markdown' })).toBeUndefined()
  expect(await marked(ui)).toBe('English')

  const chinese = await ui.find({ type: 'Button', text: /Simplified Chinese/ })
  await ui.press({ key: String(chinese?.key) })
  expect(await drawn(ui)).toEqual([replaced('ZH-TEXT', 'Japanese')])
  expect(await ui.find({ type: 'Markdown' })).toBeUndefined()
  expect(await marked(ui)).toBe('Simplified Chinese')
  await ui.unmount()
})

// Without a main language nothing is translated as a turn ends, but a
// translation that is asked for still takes the reply's place.
test(
  'replaceOriginal needs no main language for a translation that is asked for',
  using({ languages: 'zh-CN, en', replaceOriginal: true }),
  async ($, on) => {
    engine(on)
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    const ui = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
    const main = await ui.find({ type: 'Button', text: /Simplified Chinese/ })
    await ui.press({ key: String(main?.key) })

    expect(await drawn(ui)).toEqual([replaced('ZH-TEXT', 'English')])
    expect(await marked(ui)).toBe('Simplified Chinese')
    await ui.unmount()
  },
)

test('with replaceOriginal an open main-language translation takes the place of the reply', REPLACING, async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
  const main = await ui.find({ type: 'Button', text: /Simplified Chinese/ })
  await ui.press({ key: String(main?.key) })

  expect(await drawn(ui)).toEqual([replaced('ZH-TEXT', 'English')])
  expect(await ui.find({ type: 'Text', text: /Translation ·/ })).toBeUndefined()

  // Original puts the reply back and keeps the translation a press away.
  const original = await ui.find({ type: 'Button', text: /^(✓ )?Original$/ })
  await ui.press({ key: String(original?.key) })
  expect(await drawn(ui)).toEqual([FINAL_EN])
  expect(await ui.find({ type: 'Markdown' })).toBeUndefined()
  expect(await marked(ui)).toBe('Original')
  await ui.unmount()
})

// The mark stays on the translation's last line, where it can: after a code
// block it takes a paragraph of its own, and in Chinese it needs no space.
test('a translation in the reply\'s place ends with a mark for what it was translated from', REPLACING, async ($, on) => {
  engine(on, { answer: translation => `<translation>\n${translation}\n\n\`\`\`sh\nnpm test\n\`\`\`\n</translation>` })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
  const main = await ui.find({ type: 'Button', text: /Simplified Chinese/ })
  await ui.press({ key: String(main?.key) })
  expect(await drawn(ui)).toEqual(['ZH-TEXT\n\n```sh\nnpm test\n```\n\n*(translated from English)*'])
  await ui.unmount()
})

test(
  'the mark is written in the interface language',
  using({ languages: 'zh-CN, en', primaryLanguage: 'zh-CN', replaceOriginal: true, uiLanguage: 'zh-CN' }),
  async ($, on) => {
    engine(on)
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    const ui = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
    const main = await ui.find({ type: 'Button', text: /简体中文/ })
    await ui.press({ key: String(main?.key) })
    expect(await drawn(ui)).toEqual(['ZH-TEXT*（翻译自英语）*'])
    await ui.unmount()
  },
)

// Seen in use: asked for Simplified Chinese, the model handed a Japanese
// reply back unchanged, and it showed in the reply's place as if translated.
test('a translation still in the reply\'s own language is asked for once more', REPLACING, async ($, on) => {
  let calls = 0
  const { asked } = engine(on, {
    answer: translation => `<translation>\n${calls++ === 0 ? FINAL_JA : translation}\n</translation>`,
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...reply(FINAL_JA), surface: 'desktop' })
  const main = await ui.find({ type: 'Button', text: /Simplified Chinese/ })
  await ui.press({ key: String(main?.key) })

  expect(asked).toHaveLength(2)
  expect(asked[0]?.system).toContain('written in Japanese')
  expect(asked[0]?.system).not.toContain('untranslated')
  expect(asked[1]?.system).toContain('untranslated')
  expect(await drawn(ui)).toEqual([replaced('ZH-TEXT', 'Japanese')])
  await ui.unmount()
})

test('a reply that keeps coming back untranslated shows an error and keeps nothing', REPLACING, async ($, on) => {
  const { asked, store } = engine(on, { answer: () => `<translation>\n${FINAL_JA}\n</translation>` })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...reply(FINAL_JA), surface: 'desktop' })
  const main = await ui.find({ type: 'Button', text: /Simplified Chinese/ })
  await ui.press({ key: String(main?.key) })

  expect(asked).toHaveLength(2)
  expect(await ui.find({ type: 'Markdown' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /the reply came back untranslated/ })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: /\u21BB/ })).toBeDefined()
  expect(await drawn(ui)).toEqual([FINAL_JA])
  expect(store.has(`t:${fingerprint(FINAL_JA)}`)).toBe(false)
  await ui.unmount()
})

test('a kept translation still in the reply\'s own language is dropped and the reply offered afresh', REPLACING, async ($, on) => {
  const { asked, store } = engine(on)
  store.set(`t:${fingerprint(FINAL_JA)}`, { texts: { 'zh-Hans': FINAL_JA }, language: 'zh-Hans', isHidden: false })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...reply(FINAL_JA), surface: 'desktop' })
  // The kept text is the reply itself, so only the missing heading and the
  // Original mark tell that it is not drawn in the reply's place.
  expect(await ui.find({ type: 'Text', text: /Translation ·/ })).toBeUndefined()
  expect(await marked(ui)).toBe('Original')
  expect(await drawn(ui)).toEqual([FINAL_JA])
  const main = await ui.find({ type: 'Button', text: /Simplified Chinese/ })
  expect(main?.props.label).toBe('Simplified Chinese')

  await ui.press({ key: String(main?.key) })
  expect(asked).toHaveLength(1)
  expect(await drawn(ui)).toEqual([replaced('ZH-TEXT', 'Japanese')])
  await ui.unmount()
})

// A long English reply, long enough to be held to the length check.
const LONG_EN = Array.from(
  { length: 6 },
  (_, i) => `Step ${i + 1} of the fix rewrites the parser so that it reads the new field before the old one.`,
).join(' ')
const LONG_ZH = '修复解析器'.repeat(30)
const LONG_TURN: Message[] = [
  { role: 'user', content: [{ type: 'text', text: 'Explain the fix' }] },
  { role: 'assistant', content: [{ type: 'text', text: LONG_EN }] },
]
// Seen in use: Haiku's answer to a long note, a remark and no translation.
const REMARK = '<reply>的翻译如下。由于原文是英文，需逐句翻译。'

test('a translation far shorter than the reply is asked for once more', CHINESE_READER, async ($, on) => {
  let calls = 0
  const { asked } = engine(on, {
    messages: () => LONG_TURN,
    answer: () => (calls++ === 0 ? REMARK : `<translation>\n${LONG_ZH}\n</translation>`),
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...reply(LONG_EN), surface: 'desktop' })
  const main = await ui.find({ type: 'Button', text: /Simplified Chinese/ })
  await ui.press({ key: String(main?.key) })

  expect(asked).toHaveLength(2)
  expect(asked[0]?.system).not.toContain('no full translation')
  expect(asked[1]?.system).toContain('no full translation')
  expect((await ui.find({ type: 'Markdown' }))?.text).toBe(LONG_ZH)
  await ui.unmount()
})

test('a translation that keeps coming back far too short shows an error, and \u21BB asks again', CHINESE_READER, async ($, on) => {
  let isFixed = false
  const { asked, store } = engine(on, {
    messages: () => LONG_TURN,
    answer: () => (isFixed ? `<translation>\n${LONG_ZH}\n</translation>` : REMARK),
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...reply(LONG_EN), surface: 'desktop' })
  const main = await ui.find({ type: 'Button', text: /Simplified Chinese/ })
  await ui.press({ key: String(main?.key) })

  expect(asked).toHaveLength(2)
  expect(await ui.find({ type: 'Markdown' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /the translation came back incomplete/ })).toBeDefined()
  expect(store.has(`t:${fingerprint(LONG_EN)}`)).toBe(false)

  isFixed = true
  const refresh = await ui.find({ type: 'Button', text: /\u21BB/ })
  await ui.press({ key: String(refresh?.key) })
  expect(asked).toHaveLength(3)
  expect((await ui.find({ type: 'Markdown' }))?.text).toBe(LONG_ZH)
  expect(await marked(ui)).toBe('Simplified Chinese')
  await ui.unmount()
})

test('a kept translation far shorter than the reply is dropped and the reply offered afresh', CHINESE_READER, async ($, on) => {
  const { asked, store } = engine(on, { messages: () => LONG_TURN })
  store.set(`t:${fingerprint(LONG_EN)}`, { texts: { 'zh-Hans': '的翻译如下。' }, language: 'zh-Hans', isHidden: false })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...reply(LONG_EN), surface: 'desktop' })
  expect(await ui.find({ type: 'Markdown' })).toBeUndefined()
  expect(await marked(ui)).toBe('Original')
  expect(asked).toHaveLength(0)
  await ui.unmount()
})

// ↻ over an open translation asks the model again, for one that came out
// wrong; under the original there is nothing to make again.
test('\u21BB under an open translation makes it again', CHINESE_READER, async ($, on) => {
  const { asked } = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
  expect(await ui.find({ type: 'Button', text: /\u21BB/ })).toBeUndefined()
  const main = await ui.find({ type: 'Button', text: /Simplified Chinese/ })
  await ui.press({ key: String(main?.key) })
  expect(asked).toHaveLength(1)

  const refresh = await ui.find({ type: 'Button', text: /\u21BB/ })
  await ui.press({ key: String(refresh?.key) })
  expect(asked).toHaveLength(2)
  expect((await ui.find({ type: 'Markdown' }))?.text).toBe('ZH-TEXT')
  expect(await marked(ui)).toBe('Simplified Chinese')

  const original = await ui.find({ type: 'Button', text: /^(\u2713 )?Original$/ })
  await ui.press({ key: String(original?.key) })
  expect(await ui.find({ type: 'Button', text: /\u21BB/ })).toBeUndefined()
  await ui.unmount()
})

// The band above the prompt, as the main conversation's view draws it.
const band = {
  plugin: 'reply-translate',
  component: 'AbovePrompt',
  surface: 'desktop',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 9 },
    view: {},
  },
} as const

// A note between tool calls draws no buttons: its turn's final reply has
// them, and they act on the note too. Without replaceOriginal the note's
// translation opens under it, as the reply's does.
test(
  "with translateAll a note goes with its turn's final reply",
  using({ languages: 'zh-CN, en', translateAll: true }),
  async ($, on) => {
    const { asked } = engine(on)
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

    const before = await $.ui.mount({ ...reply(WORKING), surface: 'desktop' })
    expect(await before.find({ type: 'Button' })).toBeUndefined()
    expect(await drawn(before)).toEqual([WORKING])
    await before.unmount()

    const final = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
    const main = await final.find({ type: 'Button', text: /Simplified Chinese/ })
    expect(main?.props.label).toBe('Simplified Chinese')
    await final.press({ key: String(main?.key) })
    expect(asked).toHaveLength(2)
    const prompts = asked.map(call => call.prompt).join('\n')
    expect(prompts).toContain(WORKING)
    expect(prompts).toContain(FINAL_EN)
    expect((await final.find({ type: 'Markdown' }))?.text).toBe('ZH-TEXT')

    const note = await $.ui.mount({ ...reply(WORKING), surface: 'desktop' })
    expect((await note.find({ type: 'Markdown' }))?.text).toBe('ZH-TEXT')
    expect(await drawn(note)).toEqual([WORKING])
    expect(await note.find({ type: 'Button' })).toBeUndefined()
    await note.unmount()

    // Original on the reply hides the note's translation too.
    const hide = await final.find({ type: 'Button', text: /^(✓ )?Original$/ })
    await final.press({ key: String(hide?.key) })
    const hidden = await $.ui.mount({ ...reply(WORKING), surface: 'desktop' })
    expect(await hidden.find({ type: 'Markdown' })).toBeUndefined()
    await hidden.unmount()
    await final.unmount()
  },
)

const NOTE = 'Now I will check the logs for the failing test.'
const FINAL_NEXT = 'The logs are clean, and the test passes now.'

// A fourth turn: a note before a tool call, then the final reply.
const NEXT_TURN: Message[] = [
  { role: 'user', content: [{ type: 'text', text: 'Check the logs' }] },
  {
    role: 'assistant',
    content: [
      { type: 'text', text: NOTE },
      { type: 'tool_use', id: 't2', name: 'Read', input: {} },
    ],
  },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't2', content: 'ok' }] },
  { role: 'assistant', content: [{ type: 'text', text: FINAL_NEXT }] },
]

// The history arrives only as the fourth turn ends, so every unit is new to
// the mod then; only the fourth turn's are translated, the rest wait.
test(
  'with translateAll only the latest turn is translated as it ends',
  using({ languages: 'zh-CN, en', primaryLanguage: 'zh-CN', replaceOriginal: true, translateAll: true }),
  async ($, on) => {
    let messages: Message[] = []
    const { asked, store } = engine(on, { messages: () => messages })
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

    messages = [...MESSAGES, ...NEXT_TURN]
    await $.turn.complete({ answer: FINAL_NEXT, durationMs: 1, isAborted: false, turnId: 't4', reason: 'answer' })
    const keys = [NOTE, FINAL_NEXT].map(text => `t:${fingerprint(text)}`)
    const waiting = await $.ui.mount({ ...reply(FINAL_ZH), surface: 'desktop' })
    for (let i = 0; i < 200 && !keys.every(key => store.has(key)); i++) {
      await waiting.find({ type: 'Text' })
    }
    await waiting.unmount()

    expect(asked).toHaveLength(2)
    const prompts = asked.map(call => call.prompt).join('\n')
    expect(prompts).toContain(NOTE)
    expect(prompts).toContain(FINAL_NEXT)
    expect(prompts).not.toContain(WORKING)
    expect(prompts).not.toContain(FINAL_EN)

    const note = await $.ui.mount({ ...reply(NOTE), surface: 'desktop' })
    expect(await drawn(note)).toEqual([replaced('ZH-TEXT', 'English')])
    await note.unmount()
    // An earlier turn's note waits for a press on its turn's reply.
    const working = await $.ui.mount({ ...reply(WORKING), surface: 'desktop' })
    expect(await drawn(working)).toEqual([WORKING])
    expect(await working.find({ type: 'Button' })).toBeUndefined()
    await working.unmount()
    const first = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
    expect(await first.find({ type: 'Button', text: /Simplified Chinese/ })).toBeDefined()
    await first.unmount()
  },
)

// Thinking the desktop shows as text: a narration signature and its text.
const NARRATION = 'Two windows are running against each other, so I am stopping mine.'
const NARRATED = 'EgluYXJyYXRpb24SDHh5eg=='
const HIDDEN = 'EglzdW1tYXJ5eHgSDHh5eg=='
const THOUGHT = 'I should check which process holds the port before stopping it.'

const NARRATED_TURN: Message[] = [
  { role: 'user', content: [{ type: 'text', text: 'Fix the bot' }] },
  {
    role: 'assistant',
    content: [
      { type: 'thinking', thinking: '', signature: HIDDEN },
      { type: 'thinking', thinking: THOUGHT, signature: HIDDEN },
      { type: 'thinking', thinking: `${NARRATION}\n\n`, signature: NARRATED },
      { type: 'tool_use', id: 't5', name: 'Bash', input: {} },
    ],
  },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't5', content: 'ok' }] },
  { role: 'assistant', content: [{ type: 'text', text: FINAL_NEXT }] },
]

// Seen in use: models write notes as thinking the desktop shows as text. The
// desktop draws them itself, out of the mod's reach, so no thinking is
// translated: it would cost a call for a translation nobody sees.
test(
  'with translateAll thinking is not translated, even thinking the desktop shows',
  using({ languages: 'zh-CN, en', translateAll: true }),
  async ($, on) => {
    const { asked } = engine(on, { messages: () => NARRATED_TURN })
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

    const note = await $.ui.mount({ ...reply(NARRATION), surface: 'desktop' })
    expect(await note.find({ type: 'Button' })).toBeUndefined()
    await note.unmount()

    const final = await $.ui.mount({ ...reply(FINAL_NEXT), surface: 'desktop' })
    const main = await final.find({ type: 'Button', text: /Simplified Chinese/ })
    await final.press({ key: String(main?.key) })
    const prompts = asked.map(call => call.prompt).join('\n')
    expect(asked).toHaveLength(1)
    expect(prompts).toContain(FINAL_NEXT)
    expect(prompts).not.toContain(NARRATION)
    expect(prompts).not.toContain(THOUGHT)
    await final.unmount()
  },
)

// A long turn: its note is translated once the call after it starts, not
// only when the turn ends.
test(
  'with translateAll a note is translated as the next tool call starts',
  using({ languages: 'zh-CN, en', primaryLanguage: 'zh-CN', replaceOriginal: true, translateAll: true }),
  async ($, on) => {
    let messages: Message[] = [...MESSAGES]
    const { asked, store } = engine(on, { messages: () => messages })
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

    // The turn has its note and a call so far, and no reply yet.
    messages = [...MESSAGES, ...NEXT_TURN.slice(0, 2)]
    await $.tool.call({ tool: 'Read', file_path: '/logs/test.log' })
    const key = `t:${fingerprint(NOTE)}`
    const waiting = await $.ui.mount({ ...reply(FINAL_ZH), surface: 'desktop' })
    for (let i = 0; i < 200 && !store.has(key); i++) {
      await waiting.find({ type: 'Text' })
    }
    await waiting.unmount()

    expect(asked).toHaveLength(1)
    expect(asked[0]?.prompt).toContain(NOTE)
    const note = await $.ui.mount({ ...reply(NOTE), surface: 'desktop' })
    expect(await drawn(note)).toEqual([replaced('ZH-TEXT', 'English')])
    expect(await note.find({ type: 'Button' })).toBeUndefined()
    await note.unmount()
  },
)

const FINAL_ZH_NEXT = '日志都正常，测试现在也通过了。'

// A turn of English notes ending in a Chinese reply, as Claude often writes
// for a Chinese reader.
const MIXED_TURN: Message[] = [
  { role: 'user', content: [{ type: 'text', text: '看下日志' }] },
  {
    role: 'assistant',
    content: [
      { type: 'text', text: NOTE },
      { type: 'tool_use', id: 't3', name: 'Read', input: {} },
    ],
  },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't3', content: 'ok' }] },
  { role: 'assistant', content: [{ type: 'text', text: FINAL_ZH_NEXT }] },
]

// The reply is in the main language, but its turn's note is not: the reply
// keeps buttons for the turn, and they switch the note.
test(
  'a Chinese reply with English notes keeps the buttons for its turn',
  using({
    languages: 'zh-CN, en',
    primaryLanguage: 'zh-CN',
    replaceOriginal: true,
    skipPrimaryReplies: true,
    translateAll: true,
  }),
  async ($, on) => {
    let messages: Message[] = [...MESSAGES]
    const { asked, store } = engine(on, { messages: () => messages })
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

    messages = [...MESSAGES, ...MIXED_TURN]
    await $.turn.complete({ answer: FINAL_ZH_NEXT, durationMs: 1, isAborted: false, turnId: 't4', reason: 'answer' })
    const key = `t:${fingerprint(NOTE)}`
    const waiting = await $.ui.mount({ ...reply(FINAL_ZH), surface: 'desktop' })
    for (let i = 0; i < 200 && !store.has(key); i++) {
      await waiting.find({ type: 'Text' })
    }
    await waiting.unmount()
    // Only the note: the reply is Chinese already.
    expect(asked).toHaveLength(1)

    const note = await $.ui.mount({ ...reply(NOTE), surface: 'desktop' })
    expect(await drawn(note)).toEqual([replaced('ZH-TEXT', 'English')])
    expect(await note.find({ type: 'Button' })).toBeUndefined()
    await note.unmount()

    const final = await $.ui.mount({ ...reply(FINAL_ZH_NEXT), surface: 'desktop' })
    expect(await drawn(final)).toEqual([FINAL_ZH_NEXT])
    expect(await final.find({ type: 'Text', text: /Translation ·/ })).toBeUndefined()
    // The turn reads in Chinese: its note shows the translation.
    expect(await marked(final)).toBe('Simplified Chinese')
    expect(await labels(final)).toEqual(['Original', 'Simplified Chinese', 'English', '\u21BB'])
    const showOriginal = await final.find({ type: 'Button', text: /^(✓ )?Original$/ })
    await final.press({ key: String(showOriginal?.key) })
    const original = await $.ui.mount({ ...reply(NOTE), surface: 'desktop' })
    expect(await drawn(original)).toEqual([NOTE])
    await original.unmount()
    expect(await marked(final)).toBe('Original')

    // English for the turn: the reply is translated, the note is English.
    const english = await final.find({ type: 'Button', text: /English/ })
    await final.press({ key: String(english?.key) })
    expect(asked).toHaveLength(2)
    expect(await drawn(final)).toEqual([replaced('EN-TEXT', 'Chinese')])
    const inEnglish = await $.ui.mount({ ...reply(NOTE), surface: 'desktop' })
    expect(await drawn(inEnglish)).toEqual([NOTE])
    await inEnglish.unmount()
    expect(await marked(final)).toBe('English')

    // Seen in use: a turn put in English, shown as written and then shown
    // again, came back with the note in Chinese and the reply in English. A
    // press on a language puts the whole turn in it, from what was kept.
    const hide = await final.find({ type: 'Button', text: /^(✓ )?Original$/ })
    await final.press({ key: String(hide?.key) })
    expect(await drawn(final)).toEqual([FINAL_ZH_NEXT])
    expect(await marked(final)).toBe('Original')
    const chinese = await final.find({ type: 'Button', text: /Simplified Chinese/ })
    await final.press({ key: String(chinese?.key) })
    expect(asked).toHaveLength(2)
    expect(await drawn(final)).toEqual([FINAL_ZH_NEXT])
    const inChinese = await $.ui.mount({ ...reply(NOTE), surface: 'desktop' })
    expect(await drawn(inChinese)).toEqual([replaced('ZH-TEXT', 'English')])
    await inChinese.unmount()
    expect(await marked(final)).toBe('Simplified Chinese')
    // The buttons stay put: Original and both languages, whatever it shows,
    // and ↻ while a translation is open.
    expect(await labels(final)).toEqual(['Original', 'Simplified Chinese', 'English', '\u21BB'])
    await final.unmount()
  },
)

// The band counts replies, not notes, and acts on whole turns.
test(
  'with translateAll the band counts replies and translates their notes too',
  using({ languages: 'zh-CN, en', primaryLanguage: 'zh-CN', replaceOriginal: true, translateAll: true }),
  async ($, on) => {
    const { asked } = engine(on)
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

    const row = await $.ui.mount(band)
    expect(await row.find({ type: 'Text', text: /Last 3 replies/ })).toBeDefined()
    const showAll = await row.find({ type: 'Button', text: /Simplified Chinese/ })
    await row.press({ key: String(showAll?.key) })
    expect(asked).toHaveLength(3)
    const note = await $.ui.mount({ ...reply(WORKING), surface: 'desktop' })
    expect(await drawn(note)).toEqual([replaced('ZH-TEXT', 'English')])
    await note.unmount()
    await row.unmount()
  },
)


test('the band above the prompt shows and hides the translations of the last replies at once', REPLACING, async ($, on) => {
  const { asked } = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const row = await $.ui.mount(band)
  expect(await row.find({ type: 'Text', text: /Last 3 replies/ })).toBeDefined()
  // Without showTokens no total.
  expect(await row.find({ type: 'Text', text: /Total/ })).toBeUndefined()
  const showAll = await row.find({ type: 'Button', text: /Simplified Chinese/ })
  await row.press({ key: String(showAll?.key) })

  // The English and the Japanese reply are translated into the main
  // language; the Chinese one is in it already.
  expect(asked).toHaveLength(2)
  // Every recent turn reads in Chinese now, the Chinese one as written.
  expect(await marked(row)).toBe('Simplified Chinese')
  for (const [text, from] of [[FINAL_EN, 'English'], [FINAL_JA, 'Japanese']] as const) {
    const ui = await $.ui.mount({ ...reply(text), surface: 'desktop' })
    expect(await drawn(ui)).toEqual([replaced('ZH-TEXT', from)])
    await ui.unmount()
  }
  const chinese = await $.ui.mount({ ...reply(FINAL_ZH), surface: 'desktop' })
  expect(await drawn(chinese)).toEqual([FINAL_ZH])
  await chinese.unmount()

  const showOriginals = await row.find({ type: 'Button', text: /^(✓ )?Original$/ })
  await row.press({ key: String(showOriginals?.key) })
  expect(await marked(row)).toBe('Original')
  const english = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
  expect(await drawn(english)).toEqual([FINAL_EN])
  expect(await marked(english)).toBe('Original')
  await english.unmount()

  // Shown again from what was kept: no call.
  await row.press({ key: String(showAll?.key) })
  expect(asked).toHaveLength(2)
  const again = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
  expect(await drawn(again)).toEqual([replaced('ZH-TEXT', 'English')])
  await again.unmount()
  expect(await marked(row)).toBe('Simplified Chinese')

  // One reply put in English on its own: the turns differ, so the band marks
  // nothing.
  const japanese = await $.ui.mount({ ...reply(FINAL_JA), surface: 'desktop' })
  const toEnglish = await japanese.find({ type: 'Button', text: /English/ })
  await japanese.press({ key: String(toEnglish?.key) })
  expect(await marked(japanese)).toBe('English')
  await japanese.unmount()
  expect(await marked(row)).toBeUndefined()
  await row.unmount()
})

// Seen in use: with only Chinese replies in range, Simplified Chinese on the
// band did nothing. It offers only the languages a recent reply can be put in.
test('the band offers only the languages the recent replies can be put in', REPLACING, async ($, on) => {
  const { asked } = engine(on, { messages: () => MESSAGES.slice(4, 6) })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const row = await $.ui.mount(band)
  expect(await row.find({ type: 'Text', text: /Last reply/ })).toBeDefined()
  expect(await labels(row)).toEqual(['Original', 'English'])
  expect(await marked(row)).toBe('Original')
  const english = await row.find({ type: 'Button', text: /English/ })
  await row.press({ key: String(english?.key) })
  expect(asked).toHaveLength(1)
  expect(await marked(row)).toBe('English')
  await row.unmount()
})

test(
  'the band acts on no more replies than controlRange',
  using({ languages: 'zh-CN, en', primaryLanguage: 'zh-CN', replaceOriginal: true, controlRange: 1 }),
  async ($, on) => {
    const { asked } = engine(on)
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

    const row = await $.ui.mount(band)
    expect(await row.find({ type: 'Text', text: /Last reply/ })).toBeDefined()
    const showAll = await row.find({ type: 'Button', text: /Simplified Chinese/ })
    await row.press({ key: String(showAll?.key) })

    expect(asked).toHaveLength(1)
    expect(asked[0]?.prompt).toContain(FINAL_JA)
    const english = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
    expect(await drawn(english)).toEqual([FINAL_EN])
    await english.unmount()
    await row.unmount()
  },
)

// Without a main language every reply gets its main target, and the
// translations open under the replies.
test('without replaceOriginal the band opens and hides translations under the replies', CHINESE_READER, async ($, on) => {
  const { asked } = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const row = await $.ui.mount(band)
  expect(await labels(row)).toEqual(['Original', 'Simplified Chinese', 'English'])
  expect(await marked(row)).toBe('Original')
  // English for all: the Chinese and the Japanese reply are translated, the
  // English one is in it already.
  const english = await row.find({ type: 'Button', text: /English/ })
  await row.press({ key: String(english?.key) })
  expect(asked).toHaveLength(2)
  expect(await marked(row)).toBe('English')

  const chinese = await $.ui.mount({ ...reply(FINAL_ZH), surface: 'desktop' })
  expect((await chinese.find({ type: 'Markdown' }))?.text).toBe('EN-TEXT')
  expect(await drawn(chinese)).toEqual([FINAL_ZH])
  await chinese.unmount()

  const hideAll = await row.find({ type: 'Button', text: /^(✓ )?Original$/ })
  await row.press({ key: String(hideAll?.key) })
  const hidden = await $.ui.mount({ ...reply(FINAL_ZH), surface: 'desktop' })
  expect(await hidden.find({ type: 'Markdown' })).toBeUndefined()
  await hidden.unmount()
  expect(await marked(row)).toBe('Original')
  await row.unmount()
})

// Seen in use: the translation put a formula right after a bold label, and
// the desktop drew no math on that line. A formula with a space beside it in
// the reply gets one in the translation too; code keeps its dollars as they
// are.
test('a formula gets the room beside it that the reply gives it', REPLACING, async ($, on) => {
  const ORIGINAL =
    '- **Section 5.1:** $t_{\\mathrm{mix}}$ and the Ti64 $\\bar{c}_{\\mathrm{fz}}$ of 0.02, with $x$ as before. Run `echo a$x$b` to see it.'
  const MATH_TURN: Message[] = [
    { role: 'user', content: [{ type: 'text', text: 'Which parts depend on it?' }] },
    { role: 'assistant', content: [{ type: 'text', text: ORIGINAL }] },
  ]
  const { asked } = engine(on, {
    messages: () => MATH_TURN,
    answer: () =>
      '<translation>\n- **第 5.1 节:**$t_{\\mathrm{mix}}$ 以及 Ti64 的 $\\bar{c}_{\\mathrm{fz}}$(0.02)，以及 $x$ 同前。运行 `echo a$x$b` 查看。\n</translation>',
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...reply(ORIGINAL), surface: 'desktop' })
  const main = await ui.find({ type: 'Button', text: /Simplified Chinese/ })
  await ui.press({ key: String(main?.key) })
  expect(asked[0]?.system).toContain('Keep every formula')
  expect(await drawn(ui)).toEqual([
    replaced(
      '- **第 5.1 节:** $t_{\\mathrm{mix}}$ 以及 Ti64 的 $\\bar{c}_{\\mathrm{fz}}$ (0.02)，以及 $x$ 同前。运行 `echo a$x$b` 查看。',
      'English',
    ),
  ])
  await ui.unmount()
})

// Seen in use: a reply quoting a manuscript's English abstract and wording,
// translated into Chinese with the quotes kept as they were, had more English
// words than Han characters and failed as untranslated. What a reply quotes
// does not decide its language; a reply handed back unchanged still fails.
const ABSTRACT =
  'In two-powder laser directed energy deposition, how each powder particle delivers its composition into the molten pool is not measured in situ, and grid-based models add powder at grid-cell scale. This study develops a powder-resolved model with composition transport and the solutal Marangoni force. Five line scans deposit Ti64 and H13 powder on a Ti64 substrate. The model reproduces the scan track width within 5.9% and the build height and melt depth within 7.5%. It does not reproduce the track widening with H13 or the number of retained unmelted particles. The landing site relative to the solidification front decides whether a powder particle halts, which delays its melting and dilution three to five times.'
const QUOTING = [
  'I trimmed the abstract to 249 words. Nothing is committed.',
  '',
  '- "evaporation with its recoil pressure" → "evaporation with recoil pressure".',
  '- "at H13 mass fractions of 0.1 to 0.5 in the powder flow" → "at powder-flow H13 mass fractions of 0.1–0.5".',
  '',
  'The abstract now reads:',
  `> ${ABSTRACT}`,
  '',
  'The limit is now recorded in the TODO.',
].join('\n')
const QUOTING_ZH = [
  '我把摘要删到了 249 词，还没有提交。',
  '',
  '- “evaporation with its recoil pressure” → “evaporation with recoil pressure”。',
  '- "at H13 mass fractions of 0.1 to 0.5 in the powder flow" → "at powder-flow H13 mass fractions of 0.1–0.5"。',
  '',
  '摘要现在是：',
  `> ${ABSTRACT}`,
  '',
  '字数限制已记在 TODO 里。',
].join('\n')
const QUOTING_TURN: Message[] = [
  { role: 'user', content: [{ type: 'text', text: 'Keep the abstract under 250 words.' }] },
  { role: 'assistant', content: [{ type: 'text', text: QUOTING }] },
]

test('a translation that keeps what the reply quotes in English is a translation', REPLACING, async ($, on) => {
  const { asked, store } = engine(on, {
    messages: () => QUOTING_TURN,
    answer: () => `<translation>\n${QUOTING_ZH}\n</translation>`,
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...reply(QUOTING), surface: 'desktop' })
  const main = await ui.find({ type: 'Button', text: /Simplified Chinese/ })
  await ui.press({ key: String(main?.key) })

  expect(asked).toHaveLength(1)
  expect(asked[0]?.system).toContain('written in English')
  expect(await drawn(ui)).toEqual([replaced(QUOTING_ZH, 'English')])
  expect(store.has(`t:${fingerprint(QUOTING)}`)).toBe(true)
  await ui.unmount()
})

test('a reply that quotes, handed back unchanged, is still untranslated', REPLACING, async ($, on) => {
  const { asked } = engine(on, {
    messages: () => QUOTING_TURN,
    answer: () => `<translation>\n${QUOTING}\n</translation>`,
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...reply(QUOTING), surface: 'desktop' })
  const main = await ui.find({ type: 'Button', text: /Simplified Chinese/ })
  await ui.press({ key: String(main?.key) })

  expect(asked).toHaveLength(2)
  expect(await ui.find({ type: 'Text', text: /the reply came back untranslated/ })).toBeDefined()
  await ui.unmount()
})

// Seen in use: a Chinese progress report that named Japanese streamers had
// 11 % kana among its Han characters and kana, and was taken for Japanese. As
// its turn ended it was translated into Chinese, the names stayed, and it
// failed as untranslated. This one has 19 % kana. The Japanese one, written
// mostly in kanji, has 39 %.
// The first turn, then one ending in `text`.
const turnOf = (text: string): Message[] => [...MESSAGES.slice(0, 3), { role: 'assistant', content: [{ type: 'text', text }] }]

const NAMING_ZH =
  '进度 69%，两个最密的目录已经跑完。速率仍在缓慢下滑，这是累计平均值的滞后效应。过去 12 小时刚好处理完全库最密的あおぞらみなと和ほしのユメミ，现在接手的两个目录密度低得多（さくらもちこ 6.1 句/分，另一个 3.6 句/分），预计明天中午前后完成。'
const KANJI_JA =
  '設定変更の影響範囲を確認しました。型定義の修正と単体試験の追加を完了し、全試験が合格しています。次は文書の更新です。'

test('a Chinese reply that names Japanese people is Chinese, and is not translated into Chinese', REPLACING, async ($, on) => {
  let messages = MESSAGES.slice(0, 3)
  const { asked } = engine(on, { messages: () => messages })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  messages = turnOf(NAMING_ZH)
  await $.turn.complete({ answer: NAMING_ZH, durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  const ui = await $.ui.mount({ ...reply(NAMING_ZH), surface: 'desktop' })
  for (let i = 0; i < 20; i++) {
    await ui.find({ type: 'Button' })
  }
  expect(asked).toHaveLength(0)
  expect(await drawn(ui)).toEqual([NAMING_ZH])
  expect(await ui.find({ type: 'Button', text: /English/ })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: /Simplified Chinese/ })).toBeUndefined()
  await ui.unmount()
})

test('a Japanese reply written mostly in kanji is still Japanese', CHINESE_READER, async ($, on) => {
  const { asked } = engine(on, {
    messages: () => turnOf(KANJI_JA),
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...reply(KANJI_JA), surface: 'desktop' })
  const main = await ui.find({ type: 'Button', text: /Simplified Chinese/ })
  expect(main).toBeDefined()
  await ui.press({ key: String(main?.key) })

  expect(asked).toHaveLength(1)
  expect(asked[0]?.system).toContain('written in Japanese')
  expect((await ui.find({ type: 'Markdown' }))?.text).toBe('ZH-TEXT')
  await ui.unmount()
})

// A reply can carry a passage meant to stay in its language, such as an
// email draft to paste. Seen in use: a Chinese reply giving an English draft
// was taken for English and put in Chinese as its turn ended, the draft too.
const DRAFT = [
  'Dear Professor Lee,',
  '',
  'Please find attached the slides for my proposal defense on Friday. The talk covers the model, the five line scans and the comparison with the experiments. The slides are also on the group drive, in the folder for this term. I would be glad to hear any comments before the meeting.',
  '',
  'Best regards,',
  'Alex',
].join('\n')
const CARRYING_ZH = ['邮件稿如下，英文，可以直接粘贴。发送前建议改一下附件的文件名。', '', '---', '', DRAFT, '', '---', '', '发出后告诉我，我再把会议时间记进日程。'].join('\n')
const CARRYING_EN = [
  'Here is the email draft, ready to paste. Rename the attached file before you send it.',
  '',
  '---',
  '',
  DRAFT,
  '',
  '---',
  '',
  'Tell me once it is sent, and I will put the meeting time in the calendar.',
].join('\n')

test('a translation that keeps the draft the reply carries is a translation', CHINESE_READER, async ($, on) => {
  const { asked } = engine(on, {
    messages: () => turnOf(CARRYING_EN),
    answer: () => `<translation>\n${CARRYING_ZH}\n</translation>`,
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...reply(CARRYING_EN), surface: 'desktop' })
  const main = await ui.find({ type: 'Button', text: /Simplified Chinese/ })
  await ui.press({ key: String(main?.key) })

  expect(asked).toHaveLength(1)
  expect((await ui.find({ type: 'Markdown' }))?.text).toBe(CARRYING_ZH)
  await ui.unmount()
})

// A reply in a language the mod does not recognise, here French, handed
// back as it was, is no translation either.
const FRENCH = 'Le correctif est dans le fichier de configuration, et les essais passent tous maintenant.'

test('a reply in a language not recognised, handed back unchanged, is untranslated', CHINESE_READER, async ($, on) => {
  const { asked } = engine(on, {
    messages: () => turnOf(FRENCH),
    answer: () => `<translation>\n${FRENCH}\n</translation>`,
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...reply(FRENCH), surface: 'desktop' })
  const main = await ui.find({ type: 'Button', text: /Simplified Chinese/ })
  await ui.press({ key: String(main?.key) })

  expect(asked).toHaveLength(2)
  expect(asked[1]?.system).toContain('untranslated')
  expect(await ui.find({ type: 'Text', text: /the reply came back untranslated/ })).toBeDefined()
  expect(await ui.find({ type: 'Markdown' })).toBeUndefined()
  await ui.unmount()
})

// CARRYING_ZH has more English words than Han characters, so it reads as
// English, but 44 % of it is Chinese.
const DRAFT_ZH = [
  '李教授您好：',
  '',
  '附件是我周五开题答辩的幻灯片。报告包括模型、五条单道扫描以及与实验的比较。幻灯片也放在课题组共享盘本学期的文件夹里。会前如有意见，欢迎指正。',
  '',
  '此致',
  'Alex',
].join('\n')
const ALL_ZH = CARRYING_ZH.replace(DRAFT, DRAFT_ZH)

test('a reply largely in the main language is not translated ahead of time, and its button translates it', REPLACING, async ($, on) => {
  let messages = MESSAGES.slice(0, 3)
  const { asked } = engine(on, { messages: () => messages, answer: () => `<translation>\n${ALL_ZH}\n</translation>` })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  messages = turnOf(CARRYING_ZH)
  await $.turn.complete({ answer: CARRYING_ZH, durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  const ui = await $.ui.mount({ ...reply(CARRYING_ZH), surface: 'desktop' })
  for (let i = 0; i < 20; i++) {
    await ui.find({ type: 'Button' })
  }
  expect(asked).toHaveLength(0)
  expect(await drawn(ui)).toEqual([CARRYING_ZH])

  const main = await ui.find({ type: 'Button', text: /Simplified Chinese/ })
  await ui.press({ key: String(main?.key) })
  expect(asked).toHaveLength(1)
  expect(await drawn(ui)).toEqual([replaced(ALL_ZH, 'English')])
  await ui.unmount()
})

// 13 % of this English reply is Chinese: it is translated as its turn ends.
const NAMING_EN =
  'The sign now renders well, with one wrong character: 老王 became 老庄. All ten prompts are running in the background, and I will compare the results when they finish.'

test('an English reply that names a few Chinese words is translated ahead of time', REPLACING, async ($, on) => {
  let messages = MESSAGES.slice(0, 3)
  const { asked } = engine(on, { messages: () => messages })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  messages = turnOf(NAMING_EN)
  await $.turn.complete({ answer: NAMING_EN, durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  const ui = await $.ui.mount({ ...reply(NAMING_EN), surface: 'desktop' })
  for (let i = 0; i < 50 && asked.length === 0; i++) {
    await ui.find({ type: 'Button' })
  }
  expect(asked).toHaveLength(1)
  expect(asked[0]?.system).toContain('into Simplified Chinese')
  await ui.unmount()
})

// With markPosition below, the mark leaves the translation's last line for a
// small line of its own under it, a note's too.
test(
  'with markPosition below the mark is a small line under the translation',
  using({
    languages: 'zh-CN, en',
    replaceOriginal: true,
    translateAll: true,
    showTokens: true,
    markPosition: 'below',
  }),
  async ($, on) => {
    engine(on)
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    const ui = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
    const main = await ui.find({ type: 'Button', text: /Simplified Chinese/ })
    await ui.press({ key: String(main?.key) })
    expect(await drawn(ui)).toEqual(['ZH-TEXT'])
    // On a line of its own the mark needs no brackets.
    const mark = await ui.find({ type: 'Text', text: /^Translated from English · 2 tokens$/ })
    expect(mark?.props.size).toBe('caption')
    expect(mark?.props.dimColor).toBe(true)
    await ui.unmount()

    // The turn's note was put in Chinese with it.
    const note = await $.ui.mount({ ...reply(WORKING), surface: 'desktop' })
    expect(await drawn(note)).toEqual(['ZH-TEXT'])
    expect((await note.find({ type: 'Text', text: /^Translated from English · 2 tokens$/ }))?.props.size).toBe('caption')
    await note.unmount()
  },
)

test(
  'the mark on its own line is written in the interface language, with no brackets',
  using({ languages: 'zh-CN, en', replaceOriginal: true, uiLanguage: 'zh-CN', markPosition: 'below' }),
  async ($, on) => {
    engine(on)
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    const ui = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
    const main = await ui.find({ type: 'Button', text: /简体中文/ })
    await ui.press({ key: String(main?.key) })
    expect(await drawn(ui)).toEqual(['ZH-TEXT'])
    expect(await ui.find({ type: 'Text', text: /^翻译自英语$/ })).toBeDefined()
    await ui.unmount()
  },
)

// With showTokens each translation says what its calls took, and the band
// ends with the session's total. USAGE is one input and one output token a
// call.
const COUNTING = using({ languages: 'zh-CN, en', replaceOriginal: true, showTokens: true })

test("with showTokens a translation says the tokens it took, and the band the session's total", COUNTING, async ($, on) => {
  const { store } = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
  const main = await ui.find({ type: 'Button', text: /Simplified Chinese/ })
  await ui.press({ key: String(main?.key) })
  expect(await drawn(ui)).toEqual(['ZH-TEXT *(translated from English, 2 tokens)*'])

  // Made again: the mark says what the new one took, the total counts both.
  const refresh = await ui.find({ type: 'Button', text: /\u21BB/ })
  await ui.press({ key: String(refresh?.key) })
  expect(await drawn(ui)).toEqual(['ZH-TEXT *(translated from English, 2 tokens)*'])
  await ui.unmount()

  const row = await $.ui.mount(band)
  expect(await row.find({ type: 'Text', text: /^Last 3 replies: 4 tokens · Session total: 4 tokens$/ })).toBeDefined()
  expect(store.get('u:session-1')).toBe(4)
  const kept = store.get(`t:${fingerprint(FINAL_EN)}`) as
    | { tokens?: Record<string, number>; spent?: number }
    | undefined
  expect(kept?.tokens).toEqual({ 'zh-Hans': 2 })
  expect(kept?.spent).toBe(4)
  await row.unmount()
})

test(
  'with showTokens a translation under the reply counts every call that made it',
  using({ languages: 'zh-CN, en', showTokens: true }),
  async ($, on) => {
    let calls = 0
    engine(on, {
      messages: () => LONG_TURN,
      answer: () => (calls++ === 0 ? REMARK : `<translation>\n${LONG_ZH}\n</translation>`),
    })
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    const ui = await $.ui.mount({ ...reply(LONG_EN), surface: 'desktop' })
    const main = await ui.find({ type: 'Button', text: /Simplified Chinese/ })
    await ui.press({ key: String(main?.key) })
    expect(await ui.find({ type: 'Text', text: /^Translation · Simplified Chinese · 4 tokens$/ })).toBeDefined()
    await ui.unmount()
    const row = await $.ui.mount(band)
    expect(await row.find({ type: 'Text', text: /^Last reply: 4 tokens · Session total: 4 tokens$/ })).toBeDefined()
    await row.unmount()
  },
)

// The band's own count is what its replies' translations took, every call
// counted, a failed one too; the session's total counts every reply.
test(
  "the band counts the tokens of its replies' translations, and the session's beside them",
  using({ languages: 'zh-CN, en', replaceOriginal: true, showTokens: true, controlRange: 1 }),
  async ($, on) => {
    let calls = 0
    // The first two calls (the English reply) answer; the next two (the
    // Japanese one, asked twice) hand the reply back untranslated.
    engine(on, { answer: translation => `<translation>\n${calls++ < 2 ? translation : FINAL_JA}\n</translation>` })
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    const english = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
    const toChinese = await english.find({ type: 'Button', text: /Simplified Chinese/ })
    await english.press({ key: String(toChinese?.key) })
    const refresh = await english.find({ type: 'Button', text: /\u21BB/ })
    await english.press({ key: String(refresh?.key) })
    await english.unmount()
    const japanese = await $.ui.mount({ ...reply(FINAL_JA), surface: 'desktop' })
    const chinese = await japanese.find({ type: 'Button', text: /Simplified Chinese/ })
    await japanese.press({ key: String(chinese?.key) })
    expect(await japanese.find({ type: 'Text', text: /the reply came back untranslated/ })).toBeDefined()
    await japanese.unmount()

    const row = await $.ui.mount(band)
    expect(await row.find({ type: 'Text', text: /^Last reply: 4 tokens · Session total: 8 tokens$/ })).toBeDefined()
    await row.unmount()
  },
)

test(
  'the counts are written in the interface language, and a reopened session goes on from its total',
  using({ languages: 'zh-CN, en', replaceOriginal: true, showTokens: true, uiLanguage: 'zh-CN' }),
  async ($, on) => {
    const { store } = engine(on)
    store.set('u:session-1', 12345)
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    const ui = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
    const main = await ui.find({ type: 'Button', text: /简体中文/ })
    await ui.press({ key: String(main?.key) })
    expect(await drawn(ui)).toEqual(['ZH-TEXT*（翻译自英语，2 tokens）*'])
    await ui.unmount()

    const row = await $.ui.mount(band)
    expect(await row.find({ type: 'Text', text: /^最近 3 条回复：2 tokens · 会话总计 12,347 tokens$/ })).toBeDefined()
    await row.unmount()
  },
)

test('a kept translation shows the tokens it took when they were counted', COUNTING, async ($, on) => {
  const { asked, store } = engine(on)
  store.set(`t:${fingerprint(FINAL_EN)}`, {
    texts: { 'zh-Hans': 'ZH-TEXT' },
    language: 'zh-Hans',
    isHidden: false,
    tokens: { 'zh-Hans': 1234 },
    spent: 1300,
  })
  store.set(`t:${fingerprint(FINAL_JA)}`, { texts: { 'zh-Hans': 'ZH-TEXT' }, language: 'zh-Hans', isHidden: false })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const english = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
  expect(await drawn(english)).toEqual(['ZH-TEXT *(translated from English, 1,234 tokens)*'])
  await english.unmount()
  // Kept by a version that did not count: no count.
  const japanese = await $.ui.mount({ ...reply(FINAL_JA), surface: 'desktop' })
  expect(await drawn(japanese)).toEqual([replaced('ZH-TEXT', 'Japanese')])
  await japanese.unmount()
  expect(asked).toHaveLength(0)
  const row = await $.ui.mount(band)
  expect(await row.find({ type: 'Text', text: /^Last 3 replies: 1,300 tokens · Session total: 0 tokens$/ })).toBeDefined()
  await row.unmount()
})

test('after /clear the band counts the new session from nothing', COUNTING, async ($, on) => {
  let session = 'session-1'
  const { store } = engine(on, { session: () => session })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const english = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
  const toChinese = await english.find({ type: 'Button', text: /Simplified Chinese/ })
  await english.press({ key: String(toChinese?.key) })
  await english.unmount()

  session = 'session-2'
  const row = await $.ui.mount(band)
  expect(await row.find({ type: 'Text', text: /^Last 3 replies: 2 tokens · Session total: 0 tokens$/ })).toBeDefined()
  await row.unmount()

  const japanese = await $.ui.mount({ ...reply(FINAL_JA), surface: 'desktop' })
  const toEnglish = await japanese.find({ type: 'Button', text: /English/ })
  await japanese.press({ key: String(toEnglish?.key) })
  await japanese.unmount()
  const after = await $.ui.mount(band)
  expect(await after.find({ type: 'Text', text: /^Last 3 replies: 4 tokens · Session total: 2 tokens$/ })).toBeDefined()
  await after.unmount()
  expect(store.get('u:session-1')).toBe(2)
  expect(store.get('u:session-2')).toBe(2)
})

test('the totals of the latest sessions only are kept', COUNTING, async ($, on) => {
  const { store } = engine(on)
  for (let i = 0; i < 120; i++) {
    store.set(`u:old-${i}`, i)
  }
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const totals = [...store.keys()].filter(key => key.startsWith('u:'))
  expect(totals).toHaveLength(99)
  expect(totals[0]).toBe('u:old-21')
})

test('controlRange 0 draws no band', using({ languages: 'zh-CN, en', controlRange: 0 }), async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const row = await $.ui.mount(band)
  expect(await row.find({ type: 'Button' })).toBeUndefined()
  await row.unmount()
})

const SKIPPING = using({ languages: 'zh-CN, en', primaryLanguage: 'zh-CN', skipPrimaryReplies: true })

test('with skipPrimaryReplies a reply in the main language is left as it is', SKIPPING, async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  // No buttons and no room for them: only the engine's own drawing.
  const chinese = await $.ui.mount({ ...reply(FINAL_ZH), surface: 'desktop' })
  expect(await chinese.find({ type: 'Button' })).toBeUndefined()
  expect(await chinese.findAll({ type: 'Box' })).toHaveLength(0)
  expect(await chinese.find({ type: 'Text', text: /engine/ })).toBeDefined()
  await chinese.unmount()

  // A reply in another language still gets its buttons.
  const english = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
  expect(await english.find({ type: 'Button', text: /Simplified Chinese/ })).toBeDefined()
  await english.unmount()
})

test('with skipPrimaryReplies a main-language reply keeps a translation it already has', SKIPPING, async ($, on) => {
  const { store } = engine(on)
  store.set(`t:${fingerprint(FINAL_ZH)}`, { texts: { en: 'KEPT' }, language: 'en', isHidden: false })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...reply(FINAL_ZH), surface: 'desktop' })
  expect((await ui.find({ type: 'Markdown' }))?.text).toBe('KEPT')
  expect(await marked(ui)).toBe('English')
  await ui.unmount()
})

const PART_ONE = 'First I changed the parser so that it reads the new field.'
const PART_TWO = 'Then I updated the tests, and they all pass now.'

// One final reply written as two text blocks.
const SPLIT: Message[] = [
  { role: 'user', content: [{ type: 'text', text: 'Do it' }] },
  {
    role: 'assistant',
    content: [
      { type: 'text', text: PART_ONE },
      { type: 'text', text: PART_TWO },
    ],
  },
]

test('a reply of several blocks gets one set of buttons, under its last block, for the whole reply', CHINESE_READER, async ($, on) => {
  const { asked, store } = engine(on, { messages: () => SPLIT })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const first = await $.ui.mount({ ...reply(PART_ONE), surface: 'desktop' })
  expect(await first.find({ type: 'Button' })).toBeUndefined()
  expect(await drawn(first)).toEqual([PART_ONE])
  await first.unmount()

  const last = await $.ui.mount({ ...reply(PART_TWO), surface: 'desktop' })
  const main = await last.find({ type: 'Button', text: /Simplified Chinese/ })
  expect(main?.props.label).toBe('Simplified Chinese')
  await last.press({ key: String(main?.key) })

  expect(asked).toHaveLength(1)
  expect(asked[0]?.prompt).toContain(PART_ONE)
  expect(asked[0]?.prompt).toContain(PART_TWO)
  expect((await last.find({ type: 'Markdown' }))?.text).toBe('ZH-TEXT')
  const kept = store.get(`t:${fingerprint(`${PART_ONE}\n\n${PART_TWO}`)}`) as
    | { texts: Record<string, string> }
    | undefined
  expect(kept?.texts['zh-Hans']).toBe('ZH-TEXT')
  await last.unmount()
})

test('with replaceOriginal the earlier blocks of a reply give way to its translation', REPLACING, async ($, on) => {
  engine(on, { messages: () => SPLIT })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const last = await $.ui.mount({ ...reply(PART_TWO), surface: 'desktop' })
  const main = await last.find({ type: 'Button', text: /Simplified Chinese/ })
  await last.press({ key: String(main?.key) })
  expect(await drawn(last)).toEqual([replaced('ZH-TEXT', 'English')])
  await last.unmount()

  const first = await $.ui.mount({ ...reply(PART_ONE), surface: 'desktop' })
  expect(await drawn(first)).toEqual([])
  await first.unmount()
})

test('a reply of several blocks is translated ahead of time in one call', CHINESE_MAIN, async ($, on) => {
  let messages = SPLIT.slice(0, 1)
  const { asked } = engine(on, { messages: () => messages })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  messages = SPLIT
  await $.turn.complete({
    answer: `${PART_ONE}\n\n${PART_TWO}`,
    durationMs: 1,
    isAborted: false,
    turnId: 't1',
    reason: 'answer',
  })
  const last = await $.ui.mount({ ...reply(PART_TWO), surface: 'desktop' })
  for (let i = 0; i < 50 && asked.length === 0; i++) {
    await last.find({ type: 'Button' })
  }
  for (let i = 0; i < 20; i++) {
    await last.find({ type: 'Button' })
  }
  expect(asked).toHaveLength(1)
  expect(asked[0]?.prompt).toContain(PART_ONE)
  expect(asked[0]?.prompt).toContain(PART_TWO)
  await last.unmount()
})

test('a reply gets its buttons when the history arrives after session.start', CHINESE_READER, async ($, on) => {
  // A reopened session: the first read, at session.start, finds no history yet.
  let reads = 0
  engine(on, {
    messages: () => {
      reads += 1

      return reads === 1 ? [] : MESSAGES
    },
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...reply(FINAL_EN), surface: 'desktop' })
  let button = await ui.find({ type: 'Button', text: /Simplified Chinese/ })
  for (let i = 0; i < 50 && button === undefined; i++) {
    button = await ui.find({ type: 'Button', text: /Simplified Chinese/ })
  }

  expect(reads > 1).toBe(true)
  expect(button?.props.label).toBe('Simplified Chinese')
  await ui.unmount()
})
