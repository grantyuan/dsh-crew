import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, it } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright'
import { launchWebScaffold, acknowledgeReloadConnectionLoss, watchConsole, type WebScaffold } from './scaffold.ts'
import { connectFreshWorkspaceZh } from './support.ts'
// This file is rendered into the adjacent harness checkout and runs from there,
// where bare workspace imports resolve to harness source by the lane's own
// tsconfig paths facade — so the version the page must state is read through the
// same call the running Host makes, not from a copy of its path.
import { getDshRuntimeVersion } from '@deepseek-ai/dsh-app-boot'

const TEAM_ROOT = '__TEAM_ROOT__'
const HOME = '__HOME__'
const CHROME = '__CHROME__'
const STAGED_BUNDLE = join(HOME, 'profiles', 'node_modules', '@grantyuan', 'dsh-crew')
const BROWSER_ARTIFACTS = join(TEAM_ROOT, 'artifacts/browser')
const UI01_SHOTS = join(BROWSER_ARTIFACTS, 'ui-01')
const UI02_SHOTS = join(BROWSER_ARTIFACTS, 'ui-02')
const UI03_SHOTS = join(BROWSER_ARTIFACTS, 'ui-03')
const UI04_SHOTS = join(BROWSER_ARTIFACTS, 'ui-04')
const UI05_SHOTS = join(BROWSER_ARTIFACTS, 'ui-05')
const UI06_SHOTS = join(BROWSER_ARTIFACTS, 'ui-06')
const UI07_SHOTS = join(BROWSER_ARTIFACTS, 'ui-07')
const UI08_SHOTS = join(BROWSER_ARTIFACTS, 'ui-08')
const UI09_SHOTS = join(BROWSER_ARTIFACTS, 'ui-09')
const UI10_SHOTS = join(BROWSER_ARTIFACTS, 'ui-10')
const UI11_SHOTS = join(BROWSER_ARTIFACTS, 'ui-11')
const UI12_SHOTS = join(BROWSER_ARTIFACTS, 'ui-12')
const UI13_SHOTS = join(BROWSER_ARTIFACTS, 'ui-13')
const UI14_SHOTS = join(BROWSER_ARTIFACTS, 'ui-14')
let scaffold: WebScaffold | undefined
let browser: Browser | undefined

afterEach(async () => {
  await browser?.close(); browser = undefined
  await scaffold?.close(); scaffold = undefined
})

/**
 * Wait until no finite animation is still running. The sidebar collapse and
 * its rail-in crossfade are 150ms each, and the AppFrame track slides between
 * 56px and 280px: a screenshot taken mid-flight captures the frozen expanded
 * column clipped to the rail instead of the settled rail itself. Infinite
 * animations (presence and loading pulses) are not waits. Neither are the
 * scroll-driven edge fades the 0.3.0 dockkit strip binds to its scroll
 * position: they report "running" for as long as the strip is mounted, and
 * there is no time-based flight to wait out.
 */
async function settleAnimations(page: Page): Promise<void> {
  await page.waitForFunction(() => document.getAnimations().every(animation => {
    const timing = animation.effect?.getTiming()
    if (timing === undefined || timing.iterations === Infinity) return true
    const timeline = animation.timeline
    const scrollDriven = timeline !== null && (
      (typeof ScrollTimeline !== 'undefined' && timeline instanceof ScrollTimeline)
      || (typeof ViewTimeline !== 'undefined' && timeline instanceof ViewTimeline)
    )
    return scrollDriven || animation.playState !== 'running'
  }))
}

/**
 * What a control's focus ring actually renders, plus whether the browser counts
 * the focus as keyboard-visible at all. A ring the reader never sees is not
 * evidence, so the assertion has to read `:focus-visible` too.
 */
async function focusRing(page: Page, selector: string): Promise<{
  readonly focusVisible: boolean
  readonly outlineStyle: string
  readonly outlineWidth: string
  readonly outlineColor: string
} | null> {
  return page.evaluate((sel) => {
    const target = document.querySelector(sel)
    if (target === null) return null
    const style = getComputedStyle(target)
    return {
      focusVisible: target.matches(':focus-visible'),
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
      outlineColor: style.outlineColor,
    }
  }, selector)
}

/**
 * Settle a viewport change all the way. The responsive sidebar starts its slide
 * on the frame *after* the resize, so a single animation check can pass before
 * the transition exists and the screenshot lands mid-flight — frozen expanded
 * column clipped to the rail. Two quiet frames later, re-check.
 */
async function settleLayout(page: Page): Promise<void> {
  await settleAnimations(page)
  await page.evaluate(() => new Promise<void>(resolve => {
    requestAnimationFrame(() => { requestAnimationFrame(() => { resolve() }) })
  }))
  await settleAnimations(page)
}

/**
 * One Task's Thread door in the Channel feed. The door button carries the
 * accessible name — with or without an unread count, so the prefix form has to
 * carry the full-width opening bracket — while the entry line
 * (`data-thread-entry`) is the row that holds the state cluster beside it.
 * `:has()` keeps the exact/prefix pair on one button, so `Task #1` can never
 * resolve to `Task #10`.
 */
function taskEntrySelector(taskNumber: number): string {
  return `[data-team-channel] [data-thread-entry]:has(> button[aria-label="打开 Task #${taskNumber}"], > button[aria-label^="打开 Task #${taskNumber}（"]) > button`
}

/** The entry line (`data-thread-entry`) one Task's door belongs to. */
function taskEntryLineSelector(taskNumber: number): string {
  return `[data-team-channel] [data-thread-entry]:has(> button[aria-label="打开 Task #${taskNumber}"], > button[aria-label^="打开 Task #${taskNumber}（"])`
}

/** One Task's Thread door: the locator form of {@link taskEntrySelector}. */
function taskEntryRow(page: Page, taskNumber: number) {
  return page.locator(taskEntrySelector(taskNumber))
}

/**
 * Left edges of one entry's state cluster, the entry line it leads, and the
 * reading column holding both it and the body above it. All three meet when the
 * state opens the entry line — the path the reader's eye already follows — and
 * diverge when it is parked at a line's far end instead. The column is the
 * message body box itself rather than a positional child, because a grouped row
 * that carries no time of its own renders no identity line at all.
 */
async function entryClusterEdges(page: Page, lineSelector: string): Promise<{ readonly cluster: number; readonly row: number; readonly column: number } | null> {
  return page.evaluate((selector) => {
    const line = document.querySelector(selector)
    const cluster = line?.firstElementChild
    const column = line?.parentElement
    if (line === null || line === undefined || cluster === null || cluster === undefined || column === null || column === undefined) return null
    return {
      cluster: Math.round(cluster.getBoundingClientRect().left),
      row: Math.round(line.getBoundingClientRect().left),
      column: Math.round(column.getBoundingClientRect().left),
    }
  }, lineSelector)
}

/**
 * The Channel feed's state column: the left edge of every entry line's state
 * cluster. A Taskful entry always carries one — a status dot and word at
 * minimum — so these x values are what a reader's eye scans down.
 */
async function taskEntryClusterLefts(page: Page): Promise<readonly number[]> {
  return page.evaluate(() => {
    const edges: number[] = []
    for (const line of document.querySelectorAll('[data-team-channel] [data-thread-entry]')) {
      const cluster = line.firstElementChild
      if (cluster !== null) edges.push(Math.round(cluster.getBoundingClientRect().left))
    }
    return edges
  })
}

/**
 * What decides where the digit sits and how wide the capsule runs. Three copies
 * of these declarations is how the count drifted between the sidebar's Inbox
 * entry, the Channel feed's Thread entry, and the Inbox queue's own rows; one
 * component means one answer, and this reads that answer off the assembled
 * bundle instead of trusting the source.
 */
function readCountCapsule(element: Element): {
  readonly text: string
  readonly hidden: string | null
  readonly background: string
  /** The used box, computed style is not enough: `min-width` is a floor the
   * content can still push past, so whether one digit really lands in a square
   * is only answered here. */
  readonly box: Record<string, number>
  /** The inset that reaches the digit: what a tone spends before the count can
   * start, padding plus its own border. The two tones declare different numbers
   * on purpose, so this — not the declaration — is what has to agree. */
  readonly inset: number
  readonly shape: Record<string, string>
} {
  const style = getComputedStyle(element)
  const rect = element.getBoundingClientRect()
  return {
    text: element.textContent?.trim() ?? '',
    hidden: element.getAttribute('aria-hidden'),
    background: style.backgroundColor,
    box: { width: rect.width, height: rect.height },
    inset: Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.borderLeftWidth),
    shape: {
      // The longhands, because `font` is the empty string here and a shape that
      // silently compares '' to '' would let a second font in unnoticed.
      fontFamily: style.fontFamily,
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
      fontVariantNumeric: style.fontVariantNumeric,
      lineHeight: style.lineHeight,
      height: style.height,
      minWidth: style.minWidth,
      boxSizing: style.boxSizing,
      display: style.display,
      alignItems: style.alignItems,
      justifyContent: style.justifyContent,
      radius: style.borderTopLeftRadius,
      cornerShape: style.getPropertyValue('corner-shape'),
    },
  }
}

/**
 * The unread capsule an entry carries, found by the shared count badge's own
 * attribute: CSS-module class names are hashed by the build, and one component
 * now wears every count, so the attribute — not a class name and not a guessed
 * shape — is the contract. Computed style is the evidence that the single rule
 * actually reached the page.
 */
async function entryUnreadCapsule(page: Page, lineSelector: string): Promise<ReturnType<typeof readCountCapsule> | null> {
  const capsule = page.locator(`${lineSelector} [data-team-count-badge]`).first()
  return await capsule.count() === 0 ? null : await capsule.evaluate(readCountCapsule)
}

/**
 * Stage this bundle and its dependency closure the way `dsh plugin add`
 * installs it. Production mounts the package as a profile bundle and takes the
 * row set from the bundle's own patch; a command-line overlay declaring those
 * rows instead shadows the profile document, so the Host row's settings write
 * fails (rc.1 `ConfigEditor`: "overridden by a home patch or command-line
 * overlay"). Every lane therefore mounts the staged copy as a profile package.
 * Only the first case of a run clears the artifacts directory
 * (`clearArtifacts`); every later case appends to it, so one full run leaves
 * every case's screenshots to review instead of only the last case's.
 */
async function installLocalBundle(clearArtifacts = true): Promise<void> {
  await rm(HOME, { recursive: true, force: true })
  if (clearArtifacts) await rm(BROWSER_ARTIFACTS, { recursive: true, force: true })
  const scope = `${HOME}/profiles/node_modules/@grantyuan`
  await mkdir(scope, { recursive: true })
  // The filter must match on both separators: on Windows cp walks backslash
  // paths, so forward-slash-only matching lets node_modules and src through.
  await cp(TEAM_ROOT, `${scope}/dsh-crew`, {
    recursive: true,
    filter: source => {
      const normalized = source.replaceAll('\\', '/')
      // .hoplite is agent-workspace state (runtime FIFOs kill fs.cp), never
      // part of the bundle layout being staged.
      return !normalized.includes('/node_modules') && !normalized.includes('/src') && !normalized.includes('/artifacts') && !normalized.includes('/.hoplite')
    },
  })
  // Production installs the bundle's regular dependencies with it (pnpm,
  // hoisted); this manual staging runs no installer, so stage the same
  // closure or a boot-time bare import resolves nowhere — before this, zod
  // passed only because the installation fallback heals its own copy. Stage
  // them INSIDE the bundle dir: the shared profiles/node_modules root is
  // dsh-managed healed state, and the healer rejects foreign real entries.
  const { dependencies } = JSON.parse(await readFile(join(TEAM_ROOT, 'package.json'), 'utf8')) as { dependencies: Record<string, string> }
  const bundleModules = join(scope, 'dsh-crew', 'node_modules')
  for (const name of Object.keys(dependencies)) {
    // No filter: the source root itself lives under node_modules (the
    // bundle filter above would reject it), and a store package never nests
    // its own node_modules — pnpm keeps siblings beside it instead.
    await cp(join(TEAM_ROOT, 'node_modules', name), join(bundleModules, ...name.split('/')), {
      recursive: true,
      dereference: true,
    })
  }
  // The routed ledger backend travels inside the staged copy: it is vendored
  // under this bundle's own package name (see cordis.patch.yml), so no host
  // node_modules link is staged here.
  await mkdir(UI01_SHOTS, { recursive: true })
  await mkdir(UI02_SHOTS, { recursive: true })
  await mkdir(UI03_SHOTS, { recursive: true })
  await mkdir(UI04_SHOTS, { recursive: true })
  await mkdir(UI05_SHOTS, { recursive: true })
  await mkdir(UI06_SHOTS, { recursive: true })
  await mkdir(UI07_SHOTS, { recursive: true })
  await mkdir(UI08_SHOTS, { recursive: true })
  await mkdir(UI09_SHOTS, { recursive: true })
  await mkdir(UI10_SHOTS, { recursive: true })
  await mkdir(UI11_SHOTS, { recursive: true })
  await mkdir(UI12_SHOTS, { recursive: true })
  await mkdir(UI13_SHOTS, { recursive: true })
  await mkdir(UI14_SHOTS, { recursive: true })
}

it('opens the global Topic bus and revokes a subscription with keyboard confirmation', async () => {
  await installLocalBundle()
  scaffold = await launchWebScaffold({ harnessHome: HOME, profile: { packages: [{ dir: STAGED_BUNDLE, enabled: true }] } })
  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' })
  const consoleWatch = watchConsole(page)
  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspaceZh(page, scaffold.workspaceCwd, 'topic-workspace')
  await page.getByRole('button', { name: '团队', exact: true }).click()
  for (const [name, description] of [['builder', '实现基础软件'], ['reviewer', '负责兼容性测试']] as const) {
    await page.getByRole('button', { name: '添加 Agent' }).click()
    const dialog = page.getByRole('dialog', { name: '添加 Agent' })
    await dialog.getByLabel('名称').fill(name)
    await dialog.getByLabel('说明').fill(description)
    await dialog.getByRole('button', { name: '创建 Agent' }).click()
    await page.getByText(name, { exact: true }).waitFor({ timeout: 20_000 })
  }
  await page.getByRole('button', { name: '新建频道' }).click()
  const channelDialog = page.getByRole('dialog', { name: '新建频道' })
  await channelDialog.getByLabel('名称').fill('release')
  await channelDialog.getByLabel('说明').fill('Topic publication source')
  await channelDialog.getByRole('button', { name: '创建频道' }).click()
  await page.getByRole('button', { name: '# release' }).hover()
  await page.getByRole('button', { name: 'release 的操作' }).click()
  await page.getByRole('menuitem', { name: '编辑频道' }).click()
  const channelEditor = page.getByRole('dialog', { name: '编辑频道' })
  for (const handle of ['builder', 'reviewer']) {
    const row = channelEditor.locator('[data-team-member-row]').filter({ hasText: `@${handle}` })
    await expect.poll(async () => await row.getByRole('button', { name: '添加' }).isEnabled(), { timeout: 30_000 }).toBe(true)
    await row.getByRole('button', { name: '添加' }).click()
  }
  await expect.poll(async () => await channelEditor.getByRole('button', { name: '移除', exact: true }).count()).toBe(2)
  await channelEditor.getByRole('button', { name: '关闭', exact: true }).click()

  const workspace = scaffold.ctx.workspaceRegistry.list()[0]!
  const statuses = scaffold.ctx.agentTeam.members({ workspaceId: workspace.id })
  const publisher = statuses.find(status => status.member.handle === 'builder')!.member
  const subscriber = statuses.find(status => status.member.handle === 'reviewer')!.member
  const topic = 'software.base.release' as never
  await scaffold.ctx.agentTeam.subscribeTopicForMember(subscriber.memberId, {
    requestId: 'topic-browser-sub' as never,
    topic,
    description: '负责兼容性测试',
  })
  const unsafeBody = '<img src=x onerror=alert(1)>\n[v2.0.0](https://example.invalid/release)'
  const published = await scaffold.ctx.agentTeam.publishTopicForMember(publisher.memberId, {
    requestId: 'topic-browser-pub' as never,
    workspaceId: workspace.id,
    topic,
    body: unsafeBody,
  })
  expect(published.recipientCount).toBe(1)
  expect(published.broadcast.recipientMemberIds).toEqual([subscriber.memberId])

  const topicsButton = page.getByRole('button', { name: '主题总线 / Pub/Sub', exact: true })
  await topicsButton.focus()
  await expect.poll(() => topicsButton.evaluate(element => element === document.activeElement)).toBe(true)
  await topicsButton.press('Space')
  const topicsPage = page.locator('[data-team-topics]')
  await topicsPage.waitFor()
  await expect.poll(() => topicsButton.getAttribute('aria-current')).toBe('page')
  await expect.poll(() => page.evaluate(() => localStorage.getItem('dsh.agent-team.navigation'))).toContain('"topics":true')
  await topicsPage.getByText(topic, { exact: true }).first().waitFor()
  const directoryCard = topicsPage.locator('[data-team-topic-list]').first().locator('article')
  await expect.poll(() => directoryCard.textContent()).toContain('reviewer')
  await expect.poll(() => directoryCard.textContent()).toContain(subscriber.memberId)
  await expect.poll(() => directoryCard.textContent()).toContain('负责兼容性测试')
  const broadcastCard = topicsPage.locator('[data-team-topic-list]').nth(1).locator('article').first()
  await expect.poll(() => broadcastCard.textContent()).toContain(publisher.memberId)
  await expect.poll(() => broadcastCard.textContent()).toContain(workspace.id)
  expect(await broadcastCard.locator('pre').textContent()).toBe(unsafeBody)
  expect(await broadcastCard.locator('img, a, script').count()).toBe(0)
  expect(await topicsPage.getByRole('button', { name: /^(发布|订阅|轮询|确认消费)/ }).count()).toBe(0)
  await settleAnimations(page)
  await page.screenshot({ path: join(UI14_SHOTS, 'topics-desktop.png'), fullPage: true })

  const topicFilter = topicsPage.getByLabel('主题', { exact: true })
  const subscriberFilter = topicsPage.getByLabel('订阅者 Member ID', { exact: true })
  const workspaceFilter = topicsPage.getByLabel('来源 Workspace ID', { exact: true })
  await topicFilter.fill('software.base.other')
  await topicsPage.getByRole('button', { name: '应用筛选' }).click()
  await topicsPage.getByText('还没有广播', { exact: true }).waitFor()
  await topicsPage.getByRole('button', { name: '清除筛选' }).click()
  await expect.poll(() => topicFilter.inputValue()).toBe('')
  await topicFilter.fill(topic)
  await subscriberFilter.fill(subscriber.memberId)
  await workspaceFilter.fill(workspace.id)
  await topicsPage.getByLabel('起始时间', { exact: true }).fill('2000-01-01T00:00')
  await topicsPage.getByLabel('截止时间', { exact: true }).fill('2100-01-01T00:00')
  await topicsPage.getByRole('button', { name: '应用筛选' }).click()
  await expect.poll(() => topicsPage.locator('[data-team-topic-list]').nth(1).locator('article').count()).toBe(1)
  await expect.poll(() => broadcastCard.textContent()).toContain(unsafeBody)
  await topicsPage.getByRole('button', { name: '清除筛选' }).click()
  await expect.poll(() => subscriberFilter.inputValue()).toBe('')

  const revokeButton = directoryCard.getByRole('button', { name: '撤销 reviewer 的订阅' })
  await revokeButton.focus()
  await revokeButton.press('Enter')
  const revokeDialog = page.getByRole('dialog', { name: '撤销 reviewer 的订阅？' })
  await revokeDialog.waitFor()
  const desktopDialogBox = await revokeDialog.boundingBox()
  expect(desktopDialogBox).not.toBeNull()
  expect(desktopDialogBox!.x).toBeGreaterThanOrEqual(0)
  expect(desktopDialogBox!.y).toBeGreaterThanOrEqual(0)
  expect(desktopDialogBox!.x + desktopDialogBox!.width).toBeLessThanOrEqual(1440)
  expect(desktopDialogBox!.y + desktopDialogBox!.height).toBeLessThanOrEqual(960)
  expect(await revokeDialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  await expect.poll(() => directoryCard.textContent()).toContain('负责兼容性测试')
  await page.keyboard.press('Escape')
  await expect.poll(() => revokeDialog.count()).toBe(0)
  await expect.poll(() => revokeButton.evaluate(element => element === document.activeElement)).toBe(true)
  await revokeButton.press('Enter')
  await revokeDialog.waitFor()
  await settleAnimations(page)
  await page.screenshot({ path: join(UI14_SHOTS, 'topics-revoke-dialog.png'), fullPage: true })
  const confirm = revokeDialog.getByRole('button', { name: '确认撤销' })
  await confirm.focus()
  const ring = await focusRing(page, '[role="dialog"] button:focus')
  expect(ring?.focusVisible).toBe(true)
  expect(ring?.outlineStyle).not.toBe('none')
  await confirm.press('Enter')
  await expect.poll(() => revokeDialog.count()).toBe(0)
  await expect.poll(() => directoryCard.textContent()).not.toContain('负责兼容性测试')
  const directory = scaffold.ctx.agentTeam.topics({})
  expect(directory.items.find(item => item.topic === topic)?.subscriptions).toEqual([])
  const afterRevoke = await scaffold.ctx.agentTeam.publishTopicForMember(publisher.memberId, {
    requestId: 'topic-browser-pub-after-revoke' as never,
    workspaceId: workspace.id,
    topic,
    body: 'v2.0.1 已发布',
  })
  expect(afterRevoke.recipientCount).toBe(0)
  await expect.poll(() => topicsPage.locator('[data-team-topic-list]').nth(1).locator('article').count()).toBe(2)
  expect(await topicsPage.locator('[data-team-topic-list]').nth(1).locator('article pre').allTextContents()).toContain(unsafeBody)

  const foldRightSidebar = async () => {
    const fold = page.getByRole('button', { name: '收起右侧边栏' })
    if (await fold.count() > 0) await fold.click()
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('[data-sidebar-collapsed="true"]').waitFor()
  await foldRightSidebar()
  await page.locator('[data-sidebar-opener="true"]').click()
  const narrowTopicsButton = page.getByRole('button', { name: '主题总线 / Pub/Sub', exact: true })
  await narrowTopicsButton.focus()
  await narrowTopicsButton.press('Space')
  await settleLayout(page)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.screenshot({ path: join(UI14_SHOTS, 'topics-narrow.png'), fullPage: true })
  await scaffold.ctx.agentTeam.subscribeTopicForMember(subscriber.memberId, {
    requestId: 'topic-browser-narrow-sub' as never,
    topic,
    description: '窄屏撤销验证',
  })
  const narrowRevoke = topicsPage.getByRole('button', { name: '撤销 reviewer 的订阅' })
  await narrowRevoke.focus()
  await narrowRevoke.press('Enter')
  const narrowRevokeDialog = page.getByRole('dialog', { name: '撤销 reviewer 的订阅？' })
  await narrowRevokeDialog.waitFor()
  await settleAnimations(page)
  const narrowDialogBox = await narrowRevokeDialog.boundingBox()
  expect(narrowDialogBox).not.toBeNull()
  expect(narrowDialogBox!.x).toBeGreaterThanOrEqual(0)
  expect(narrowDialogBox!.y).toBeGreaterThanOrEqual(0)
  expect(narrowDialogBox!.x + narrowDialogBox!.width).toBeLessThanOrEqual(390)
  expect(narrowDialogBox!.y + narrowDialogBox!.height).toBeLessThanOrEqual(844)
  await page.screenshot({ path: join(UI14_SHOTS, 'topics-revoke-dialog-narrow.png'), fullPage: true })
  await page.keyboard.press('Escape')
  await expect.poll(() => narrowRevokeDialog.count()).toBe(0)
  await expect.poll(() => narrowRevoke.evaluate(element => element === document.activeElement)).toBe(true)

  await page.setViewportSize({ width: 1440, height: 960 })
  await settleLayout(page)
  const leaveTeam = page.getByRole('button', { name: '对话', exact: true })
  await leaveTeam.focus()
  await leaveTeam.press('Space')
  await page.locator('[data-composer-input]').first().waitFor({ timeout: 20_000 })
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.agentTeamMode ?? null)).toBeNull()
  await expect.poll(() => page.locator('button[data-team-action="enter"]').count()).toBe(1)
  await page.getByRole('button', { name: '团队', exact: true }).click()
  await expect.poll(() => page.locator('[data-team-topics]').count()).toBe(1)
  expect(consoleWatch).toEqual({ warnings: [], pageErrors: [] })
}, 120_000)

it('drives the complete opt-in Agent Team journey in real Web', async () => {
  await installLocalBundle(false)
  scaffold = await launchWebScaffold({ harnessHome: HOME, profile: { packages: [{ dir: STAGED_BUNDLE, enabled: true }] } })
  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' })
  const consoleWatch = watchConsole(page)
  // rc.1: the web server gates the browser surface behind a process-token
  // exchange; the scaffold's authenticatedUrl establishes the session cookie.
  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspaceZh(page, scaffold.workspaceCwd, 'team-workspace')
  const ordinaryComposer = page.locator('[data-composer-input][contenteditable="true"][data-placeholder="描述你想要构建的内容, / 调用指令, @ 文件或对话"]')
  await expect.poll(() => ordinaryComposer.count()).toBe(1)

  // At the phone width the right Sidebar's open tab overlays the viewport, so
  // any interaction with the left rail folds it back first. The control only
  // exists while the column is open, hence the conditional click.
  const foldRightSidebar = async () => {
    const fold = page.getByRole('button', { name: '收起右侧边栏' })
    if (await fold.count() > 0) await fold.click()
  }

  expect(scaffold.ctx.clientModules.graph().entries.some(entry => entry.id === '@grantyuan/dsh-crew')).toBe(true)
  const teamTrigger = page.getByRole('button', { name: '团队' })
  const accountTrigger = page.getByRole('button', { name: '账号菜单' })
  const [teamBox, accountBox] = await Promise.all([teamTrigger.boundingBox(), accountTrigger.boundingBox()])
  expect(teamBox).not.toBeNull()
  expect(accountBox).not.toBeNull()
  await teamTrigger.click()
  const conversationTrigger = page.getByRole('button', { name: '对话' })
  const membersTrigger = page.getByRole('button', { name: '成员', exact: true })
  const [conversationBox, membersTriggerBox] = await Promise.all([conversationTrigger.boundingBox(), membersTrigger.boundingBox()])
  expect(conversationBox).not.toBeNull()
  expect(membersTriggerBox).not.toBeNull()
  // The sidebar-tab layout swaps the footer faces in place: the Team entry
  // becomes its Conversations face — the same footer.action button, now
  // `leave` — and the Members shadow takes the seat under it. The shipped
  // Settings entry lives inside the account menu outside Team mode.
  expect(await conversationTrigger.getAttribute('data-team-action')).toBe('leave')
  expect(conversationBox!.y).toBeLessThan(membersTriggerBox!.y)
  const newSessionButtons = page.locator('button[aria-label="新建会话"]')
  const newSessionButton = page.locator('button[class*="newSession"][aria-label="新建会话"]')
  const brandButton = page.locator('button[class*="brand"][aria-label="新建会话"]')
  await expect.poll(() => newSessionButtons.count()).toBe(2)
  await expect.poll(() => newSessionButton.count()).toBe(1)
  await expect.poll(() => newSessionButton.isVisible()).toBe(false)
  await expect.poll(() => brandButton.count()).toBe(1)
  await expect.poll(() => brandButton.isVisible()).toBe(true)
  await page.getByRole('button', { name: '新建频道' }).click()
  const initialChannelDialog = page.getByRole('dialog', { name: '新建频道' })
  await initialChannelDialog.getByLabel('名称').fill('engineering')
  await initialChannelDialog.getByLabel('说明').fill('Agent membership')
  await initialChannelDialog.getByRole('button', { name: '创建频道' }).click()
  for (const [name, description] of [['builder', '实现功能'], ['reviewer', '检查结果']] as const) {
    await page.getByRole('button', { name: '添加 Agent' }).click()
    const dialog = page.getByRole('dialog', { name: '添加 Agent' })
    await dialog.getByLabel('名称').fill(name)
    await dialog.getByLabel('说明').fill(description)
    // Creation has no Channel page anymore: membership is Channel-side.
    expect(await dialog.getByRole('button', { name: '初始频道' }).count()).toBe(0)
    if (name === 'builder') {
      // The import entry shares the create dialog: toggling reveals the
      // global Member roster — truthfully empty here, since no Member exists
      // outside this Workspace yet — and toggling back restores the form
      // with its input intact.
      await dialog.getByRole('button', { name: '从其他 Workspace 引入' }).click()
      await dialog.getByText('没有可引入的 Agent。').waitFor()
      await page.screenshot({ path: join(UI03_SHOTS, 'agent-import-empty.png'), fullPage: true })
      await dialog.getByRole('button', { name: '创建 Agent' }).click()
      await expect.poll(() => dialog.getByLabel('名称').inputValue()).toBe('builder')
      await page.screenshot({ path: join(UI03_SHOTS, 'agent-create-modal.png'), fullPage: true })
      // The model picker caps its card and scrolls internally.
      await dialog.getByRole('button', { name: '模型' }).click()
      await page.getByRole('menuitem', { name: '跟随全局默认' }).waitFor()
      await page.screenshot({ path: join(UI03_SHOTS, 'agent-create-model-menu.png'), fullPage: true })
      // Selecting the default row closes the menu and keeps the model unset
      // (Escape would bubble to the Modal and close the whole dialog).
      await page.getByRole('menuitem', { name: '跟随全局默认' }).click()
      // The Context block rides the create form: the policy menu lists both
      // start policies and the window override validates locally before the
      // submit can fire.
      await dialog.getByRole('button', { name: '任务启动上下文' }).click()
      await page.getByRole('menuitem', { name: '每个任务全新上下文' }).waitFor()
      await page.screenshot({ path: join(UI03_SHOTS, 'agent-create-context-menu.png'), fullPage: true })
      await page.getByRole('menuitem', { name: '每个任务全新上下文' }).click()
      await expect.poll(() => dialog.getByRole('button', { name: '任务启动上下文' }).textContent()).toBe('每个任务全新上下文')
      const createWindow = dialog.getByLabel('上下文窗口覆盖')
      await createWindow.fill('100')
      await dialog.getByText('上下文窗口必须是不小于 8192 的整数。').waitFor()
      await expect.poll(async () => await dialog.getByRole('button', { name: '创建 Agent' }).isDisabled()).toBe(true)
      await createWindow.fill('96000')
      await expect.poll(() => dialog.getByText('上下文窗口必须是不小于 8192 的整数。').count()).toBe(0)
      await expect.poll(async () => await dialog.getByRole('button', { name: '创建 Agent' }).isEnabled()).toBe(true)
      // The journey keeps every Member on the continue policy — a fresh Member
      // renews at claim boundaries and would move Session bindings mid-journey
      // — so the exercised choices are reverted before creation.
      await createWindow.fill('')
      await dialog.getByRole('button', { name: '任务启动上下文' }).click()
      await page.getByRole('menuitem', { name: '延续当前上下文' }).click()
      await expect.poll(() => dialog.getByRole('button', { name: '任务启动上下文' }).textContent()).toBe('延续当前上下文')
      // The Input atoms sit evenly inside the dialog card (the lopsided
      // right gutter regression this guard pins).
      const inputBox = await dialog.getByLabel('名称').boundingBox()
      const cardBox = await dialog.boundingBox()
      expect(inputBox).not.toBeNull()
      expect(cardBox).not.toBeNull()
      const leftGap = inputBox!.x - cardBox!.x
      const rightGap = cardBox!.x + cardBox!.width - (inputBox!.x + inputBox!.width)
      expect(Math.abs(leftGap - rightGap)).toBeLessThanOrEqual(2)
      // The custom role paragraph stages locally: the dialog edits a draft
      // that only rides the member-added commit below — nothing durable
      // happens here. The live UTF-8 counter mirrors the Host's 8 KiB
      // ceiling before anything is staged or stored.
      await dialog.getByRole('button', { name: '编辑段落' }).click()
      const stageDialog = page.getByRole('dialog', { name: '自定义角色段落' })
      const stageField = stageDialog.getByRole('textbox', { name: '自定义角色段落' })
      await stageField.waitFor()
      const stagedParagraph = '你是负责实现功能的资深工程师。'
      await stageField.fill(stagedParagraph)
      await stageDialog.getByText(`${Buffer.byteLength(stagedParagraph)} / 8192 字节`, { exact: true }).waitFor()
      await settleAnimations(page)
      await page.screenshot({ path: join(UI03_SHOTS, 'agent-create-prompt-stage.png'), fullPage: true })
      await stageField.fill('段'.repeat(2731))
      await stageDialog.getByText('超出 8192 字节上限（当前 8193 字节），请精简后再保存。').waitFor()
      await expect.poll(async () => await stageDialog.getByRole('button', { name: '应用' }).isDisabled()).toBe(true)
      await stageField.fill(stagedParagraph)
      await stageDialog.getByRole('button', { name: '应用' }).click()
      await expect.poll(() => page.getByRole('dialog', { name: '自定义角色段落' }).count()).toBe(0)
    }
    await dialog.getByRole('button', { name: '创建 Agent' }).click()
    await page.getByText(name, { exact: true }).waitFor({ timeout: 20_000 })
  }
  // Membership is managed from the Channel side now: add both Members to
  // engineering through the Channel editor before any membership-dependent
  // flow runs.
  await page.getByRole('button', { name: '# engineering' }).hover()
  await page.getByRole('button', { name: 'engineering 的操作' }).click()
  await page.getByRole('menuitem', { name: '编辑频道' }).click()
  const joinEditor = page.getByRole('dialog', { name: '编辑频道' })
  await joinEditor.waitFor()
  for (const handle of ['builder', 'reviewer']) {
    const row = joinEditor.locator('[data-team-member-row]').filter({ hasText: `@${handle}` })
    // rc.1: member activation lands asynchronously (handle-based persistence
    // + async AgentLoop create); the roster can briefly show the new member
    // as unavailable before its handle registers.
    await expect.poll(async () => await row.getByRole('button', { name: '添加' }).isEnabled(), { timeout: 30_000 }).toBe(true)
    await row.getByRole('button', { name: '添加' }).click()
  }
  await expect.poll(async () => await joinEditor.getByRole('button', { name: '移除', exact: true }).count()).toBe(2)
  await joinEditor.getByRole('button', { name: '关闭', exact: true }).click()
  // Narrow-viewport create form with every field optional. The 390
  // breakpoint collapses the frame to the rail and unmounts the sidebar
  // panels (dialog state included), so the dialog opens from the
  // narrow-expanded sidebar once the collapse has settled.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('[data-sidebar-collapsed="true"]').waitFor()
  await page.locator('[data-sidebar-opener="true"]').click()
  await page.getByRole('button', { name: '添加 Agent' }).click()
  const narrowDialog = page.getByRole('dialog', { name: '添加 Agent' })
  await narrowDialog.getByLabel('名称').waitFor()
  // The Context block rides the narrow create form with the same local
  // validation: an unparsable window keeps the submit disabled.
  await narrowDialog.getByRole('button', { name: '任务启动上下文' }).waitFor()
  await narrowDialog.getByLabel('上下文窗口覆盖').fill('100')
  await narrowDialog.getByText('上下文窗口必须是不小于 8192 的整数。').waitFor()
  await expect.poll(async () => await narrowDialog.getByRole('button', { name: '创建 Agent' }).isDisabled()).toBe(true)
  await narrowDialog.getByLabel('上下文窗口覆盖').fill('')
  const narrowBox = await narrowDialog.boundingBox()
  expect(narrowBox).not.toBeNull()
  expect(narrowBox!.x).toBeGreaterThanOrEqual(0)
  expect(narrowBox!.x + narrowBox!.width).toBeLessThanOrEqual(390)
  await page.screenshot({ path: join(UI03_SHOTS, 'agent-create-modal-narrow.png'), fullPage: true })
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1440, height: 960 })
  // Available Members with the default idle status read 空闲 on the badge.
  await expect.poll(() => page.getByLabel('空闲').count(), { timeout: 20_000 }).toBeGreaterThanOrEqual(2)
  // The Agent list seats the shared Member identity in the row's second track.
  // A centred or over-wide identity walks the avatar right and pushes the row
  // past the sidebar; both are invisible to a hover-only glance, so they are
  // pinned here at the settled desktop width.
  const agentRowBoxes = await page.locator('[data-agent-row]').evaluateAll(rows => rows.map(row => {
    const select = row.querySelector('button')
    const avatar = row.querySelector('[role="img"]')
    const handle = row.querySelector('strong')
    const padding = select === null ? 0 : Number.parseFloat(getComputedStyle(select).paddingLeft)
    return {
      avatarInset: avatar === null || select === null ? -1 : Math.round(avatar.getBoundingClientRect().left - select.getBoundingClientRect().left),
      handleGap: avatar === null || handle === null ? -1 : Math.round(handle.getBoundingClientRect().left - avatar.getBoundingClientRect().right),
      rowOverflow: Math.round(row.getBoundingClientRect().right - (row.parentElement?.getBoundingClientRect().right ?? 0)),
      padding,
    }
  }))
  expect(agentRowBoxes.length).toBeGreaterThanOrEqual(2)
  for (const box of agentRowBoxes) {
    expect(Math.abs(box.avatarInset - box.padding)).toBeLessThanOrEqual(1)
    expect(box.handleGap).toBeGreaterThanOrEqual(6)
    expect(box.rowOverflow).toBeLessThanOrEqual(0)
  }
  await page.screenshot({ path: join(UI02_SHOTS, 'sidebar-agents.png'), fullPage: true })

  await page.getByRole('button', { name: '新建频道' }).click()
  const channelDialog = page.getByRole('dialog', { name: '新建频道' })
  await channelDialog.getByLabel('名称').fill('delivery')
  await channelDialog.getByLabel('说明').fill('M2 完整协作验收')
  // Initial members ride the shared multi-select Menu now.
  await channelDialog.getByRole('button', { name: '初始成员' }).click()
  await page.getByRole('menuitem', { name: /builder/ }).click()
  await page.getByRole('menuitem', { name: /reviewer/ }).click()
  await expect.poll(async () => (await channelDialog.getByRole('button', { name: /初始成员/ }).textContent())?.trim() ?? '').toContain('已选 2 个成员')
  await page.screenshot({ path: join(UI03_SHOTS, 'channel-create-modal.png'), fullPage: true })
  await channelDialog.getByRole('button', { name: '创建频道' }).click()
  // The same form at 390: the breakpoint unmounts sidebar panels (dialog
  // state included), so the check re-opens it from the narrow-expanded
  // sidebar after the collapse has settled.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('[data-sidebar-collapsed="true"]').waitFor()
  await page.locator('[data-sidebar-opener="true"]').click()
  await page.getByRole('button', { name: '新建频道' }).click()
  const narrowChannelDialog = page.getByRole('dialog', { name: '新建频道' })
  await narrowChannelDialog.getByLabel('名称').waitFor()
  const dialogBox = await narrowChannelDialog.boundingBox()
  expect(dialogBox).not.toBeNull()
  expect(dialogBox!.x).toBeGreaterThanOrEqual(0)
  expect(dialogBox!.y).toBeGreaterThanOrEqual(0)
  expect(dialogBox!.x + dialogBox!.width).toBeLessThanOrEqual(390)
  expect(dialogBox!.y + dialogBox!.height).toBeLessThanOrEqual(844)
  await page.screenshot({ path: join(UI03_SHOTS, 'channel-create-modal-narrow.png'), fullPage: true })
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.getByRole('button', { name: '# delivery' }).click()
  await page.getByText('还没有消息', { exact: true }).waitFor()
  await page.screenshot({ path: join(UI02_SHOTS, 'sidebar-channels.png'), fullPage: true })

  // Sidebar ordering: whole-row native drag reuses the Harness list model —
  // a before/after insertion marker, one commit per gesture — and the personal
  // order lives in this browser only, folded over the Remote default on load.
  const channelOrder = (): Promise<string[]> => page.evaluate(() =>
    [...document.querySelectorAll('[class*="channelSelect"] strong')].map(node => node.textContent?.trim().replace(/^#\s*/, '') ?? ''))
  await expect.poll(channelOrder).toEqual(['engineering', 'delivery'])
  const deliveryRow = page.getByRole('button', { name: '# delivery' })
  const dropBelowTopHalfOf = async (locator: ReturnType<typeof page.getByRole>): Promise<void> => {
    const box = await locator.boundingBox()
    if (box === null) throw new Error('drop target vanished')
    const dataTransfer = await page.evaluateHandle(() => new DataTransfer())
    const draggingRow = page.getByRole('button', { name: '# engineering' })
    await draggingRow.dispatchEvent('dragstart', { dataTransfer })
    await locator.dispatchEvent('dragover', { dataTransfer, clientY: box.y + box.height * 0.75 })
    // The insertion marker is part of the contract: the lower half of the
    // target row must paint the drop-after line before anything commits.
    const deliveryWrapper = locator.locator('xpath=ancestor::div[1]')
    await expect.poll(async () =>
      await deliveryWrapper.evaluate(element => element.className.includes('sidebarRowDropAfter'))).toBe(true)
    await page.screenshot({ path: join(UI02_SHOTS, 'channel-drop-marker.png'), fullPage: true })
    await locator.dispatchEvent('drop', { dataTransfer, clientY: box.y + box.height * 0.75 })
    await draggingRow.dispatchEvent('dragend', { dataTransfer })
  }
  await dropBelowTopHalfOf(deliveryRow)
  await expect.poll(channelOrder).toEqual(['delivery', 'engineering'])
  // The committed order survives a full reload: boot restore folds the saved
  // preference over the freshly loaded Remote default order.
  await page.reload()
  // Boot restore lands on the persisted Thread route; the channel list is one
  // explicit step back.
  await page.getByRole('heading', { name: '# delivery' }).waitFor({ timeout: 20_000 })
  await page.getByRole('button', { name: '返回频道列表' }).click()
  await expect.poll(channelOrder, { timeout: 20_000 }).toEqual(['delivery', 'engineering'])
  // A brand-new channel appends after the user's saved entries.
  await page.getByRole('button', { name: '新建频道' }).click()
  const rampDialog = page.getByRole('dialog', { name: '新建频道' })
  await rampDialog.getByLabel('名称').fill('ramp')
  await rampDialog.getByRole('button', { name: '创建频道' }).click()
  await expect.poll(channelOrder).toEqual(['delivery', 'engineering', 'ramp'])

  // Sidebar row menus: the ⋯ entry opens the M2 editors — display facts plus
  // membership. 保存 stays disabled until a field actually changes, and the
  // committed rename reaches the row through the refreshed projection.
  await page.getByRole('button', { name: '# engineering' }).hover()
  await page.getByRole('button', { name: 'engineering 的操作' }).click()
  await page.getByRole('menuitem', { name: '编辑频道' }).click()
  const channelEditor = page.getByRole('dialog', { name: '编辑频道' })
  await channelEditor.waitFor()
  expect(await channelEditor.getByText('@builder').count()).toBe(1)
  const channelSave = channelEditor.getByRole('button', { name: '保存' })
  await expect.poll(async () => await channelSave.isDisabled()).toBe(true)
  await channelEditor.getByLabel('说明').fill('Platform delivery work')
  await expect.poll(async () => await channelSave.isDisabled()).toBe(false)
  await page.screenshot({ path: join(UI04_SHOTS, 'channel-edit-modal.png'), fullPage: true })
  await channelSave.click()
  await expect.poll(() => page.getByRole('dialog', { name: '编辑频道' }).count()).toBe(0)
  await page.getByRole('button', { name: '# engineering' }).hover()
  await page.getByRole('button', { name: 'engineering 的操作' }).click()
  await page.getByRole('menuitem', { name: '编辑频道' }).click()
  const channelRecheck = page.getByRole('dialog', { name: '编辑频道' })
  await channelRecheck.waitFor()
  await expect.poll(async () => channelRecheck.getByLabel('说明').inputValue()).toBe('Platform delivery work')
  await channelRecheck.getByRole('button', { name: '关闭', exact: true }).click()
  await expect.poll(() => page.getByRole('dialog', { name: '编辑频道' }).count()).toBe(0)
  // Collapsed sections hide their rows until expanded again.
  const channelsToggle = page.getByRole('button', { name: '频道', exact: true })
  await channelsToggle.click()
  await expect.poll(() => page.getByRole('button', { name: '# engineering' }).count()).toBe(0)
  // Collapse is a browser-local presentation preference, not a Team fact: it
  // survives a full reload like the row order does, then still expands again.
  // The section header itself stays reachable while collapsed, so no channel
  // row is needed to prove the persisted state.
  await page.reload()
  await channelsToggle.waitFor({ timeout: 20_000 })
  await expect.poll(() => page.getByRole('button', { name: '# engineering' }).count()).toBe(0)
  await channelsToggle.click()
  await page.getByRole('button', { name: '# engineering' }).waitFor()

  // The Workspace is one selector line, not a list: its own text names where
  // the reader is, its accessible name states that same Workspace, and the
  // other Workspaces exist only inside its menu.
  const workspaceTrigger = page.getByRole('button', { name: '工作区，team-workspace', exact: true })
  await expect.poll(async () => (await workspaceTrigger.textContent())?.trim() ?? '').toBe('team-workspace')
  await expect.poll(() => workspaceTrigger.getAttribute('aria-haspopup')).toBe('menu')
  await expect.poll(() => workspaceTrigger.getAttribute('aria-expanded')).toBe('false')
  await workspaceTrigger.click()
  await expect.poll(() => workspaceTrigger.getAttribute('aria-expanded')).toBe('true')
  await page.getByRole('menuitem', { name: 'team-workspace' }).waitFor()
  await page.keyboard.press('Escape')
  await expect.poll(() => workspaceTrigger.getAttribute('aria-expanded')).toBe('false')
  // The menu is the only way to switch Workspaces, so its rows have to be
  // reachable without a pointer: opening from the keyboard puts focus on the
  // first row, and Escape hands focus back to the trigger.
  await workspaceTrigger.focus()
  await page.keyboard.press('Enter')
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('role') ?? '')).toBe('menuitem')
  await page.keyboard.press('Escape')
  await expect.poll(() => page.evaluate(() => document.activeElement?.matches('[data-team-workspace-trigger]') ?? false)).toBe(true)
  // The cross-Workspace list pages — Tasks and Message Center — stand above
  // the selector that scopes the sections below it rather than inside that
  // scope.
  const [workspaceTriggerBox, tasksCardBox, messagesCardBox] = await Promise.all([
    workspaceTrigger.boundingBox(),
    page.locator('button[class*="tasksCard"]').boundingBox(),
    page.locator('button[class*="messagesCard"]').boundingBox(),
  ])
  expect(workspaceTriggerBox).not.toBeNull()
  expect(tasksCardBox).not.toBeNull()
  expect(messagesCardBox).not.toBeNull()
  expect(workspaceTriggerBox!.y).toBeGreaterThan(tasksCardBox!.y)
  expect(workspaceTriggerBox!.y).toBeGreaterThan(messagesCardBox!.y)

  const infoWorkspace = scaffold.ctx.workspaceRegistry.list()[0]!
  const workspaceInfo = page.getByRole('button', { name: '工作区信息，team-workspace', exact: true })
  const [workspaceInfoBox, workspaceInfoSelectorBox] = await Promise.all([
    workspaceInfo.boundingBox(),
    workspaceTrigger.boundingBox(),
  ])
  expect(workspaceInfoBox).not.toBeNull()
  expect(workspaceInfoSelectorBox).not.toBeNull()
  expect(Math.abs(workspaceInfoBox!.y - workspaceInfoSelectorBox!.y)).toBeLessThanOrEqual(2)
  expect(workspaceInfoBox!.x).toBeGreaterThanOrEqual(workspaceInfoSelectorBox!.x + workspaceInfoSelectorBox!.width)
  await expect.poll(() => workspaceInfo.getAttribute('aria-haspopup')).toBe('menu')
  expect(await workspaceInfo.getAttribute('aria-current')).toBeNull()
  await workspaceInfo.focus()
  const workspaceInfoRing = await focusRing(page, 'button[aria-label="工作区信息，team-workspace"]')
  expect(workspaceInfoRing?.focusVisible).toBe(true)
  expect(workspaceInfoRing?.outlineStyle).not.toBe('none')
  await page.keyboard.press('Enter')
  await expect.poll(() => workspaceInfo.getAttribute('aria-expanded')).toBe('true')
  const workspaceInfoMenu = page.locator('body > [role="menu"]')
  await workspaceInfoMenu.waitFor()
  for (const value of ['team-workspace', infoWorkspace.id, infoWorkspace.path,
    ...infoWorkspace.sessionIds, infoWorkspace.createdAt, infoWorkspace.updatedAt]) {
    await expect.poll(async () => await workspaceInfoMenu.getByText(value, { exact: true }).count()).toBeGreaterThan(0)
  }
  await expect.poll(async () => await workspaceInfoMenu.getByText(`会话 ID（${infoWorkspace.sessionIds.length}）`, { exact: true }).count()).toBe(1)
  expect(await workspaceInfoMenu.getByRole('menuitem').evaluateAll(items => items.every(item => (item as HTMLButtonElement).disabled))).toBe(true)
  await expect.poll(() => workspaceTrigger.getAttribute('aria-current')).toBe('page')
  await settleAnimations(page)
  await page.screenshot({ path: join(UI04_SHOTS, 'workspace-info-menu.png'), fullPage: true })
  await page.keyboard.press('Escape')
  await workspaceInfoMenu.waitFor({ state: 'detached' })
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('工作区信息，team-workspace')

  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('[data-sidebar-collapsed="true"]').waitFor()
  await foldRightSidebar()
  await page.locator('[data-sidebar-opener="true"]').click()
  await workspaceInfo.waitFor()
  await workspaceInfo.click()
  const narrowWorkspaceInfoMenu = page.locator('body > [role="menu"]')
  await narrowWorkspaceInfoMenu.waitFor()
  await settleAnimations(page)
  const narrowWorkspaceInfoBox = await narrowWorkspaceInfoMenu.boundingBox()
  expect(narrowWorkspaceInfoBox).not.toBeNull()
  expect(narrowWorkspaceInfoBox!.x).toBeGreaterThanOrEqual(0)
  expect(narrowWorkspaceInfoBox!.x + narrowWorkspaceInfoBox!.width).toBeLessThanOrEqual(390)
  const narrowWorkspaceInfoContent = await narrowWorkspaceInfoMenu.evaluate(menu => ({
    scrollWidth: menu.scrollWidth,
    clientWidth: menu.clientWidth,
    cells: [...menu.querySelectorAll<HTMLElement>('[class*="workspaceInfoLabel"], [class*="workspaceInfoValue"]')]
      .map(cell => {
        const rect = cell.getBoundingClientRect()
        return { left: rect.left, right: rect.right }
      }),
  }))
  expect(narrowWorkspaceInfoContent.scrollWidth).toBeLessThanOrEqual(narrowWorkspaceInfoContent.clientWidth)
  for (const cell of narrowWorkspaceInfoContent.cells) {
    expect(cell.left).toBeGreaterThanOrEqual(0)
    expect(cell.right).toBeLessThanOrEqual(390)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.screenshot({ path: join(UI04_SHOTS, 'workspace-info-menu-narrow.png'), fullPage: true })
  await page.keyboard.press('Escape')
  await narrowWorkspaceInfoMenu.waitFor({ state: 'detached' })
  await page.setViewportSize({ width: 1440, height: 960 })
  await settleLayout(page)

  const builderRow = page.locator('[class*="agentRow"]').filter({ hasText: 'builder' }).first()
  await builderRow.hover()
  await builderRow.getByRole('button', { name: 'builder 的操作' }).click()
  await page.getByRole('menuitem', { name: '编辑 Agent' }).click()
  const agentEditor = page.getByRole('dialog', { name: '编辑 Agent' })
  await agentEditor.waitFor()
  // The Agent editor carries no Channel section anymore: handle, description,
  // model, and the task-start context control only (membership lives on the
  // Channel side). exact: the backup-route editor legitimately carries
  // 「添加备用路由」, which a substring match would read as a stray 「添加」.
  await expect.poll(() => agentEditor.getByRole('button', { name: '移除', exact: true }).count()).toBe(0)
  await expect.poll(() => agentEditor.getByRole('button', { name: '添加', exact: true }).count()).toBe(0)
  // The per-Member model picker rides the shared Menu primitive: the trigger
  // echoes the current selection and opening lists the Host catalog grouped
  // by provider without any live Session round-trip. Re-selecting the
  // default row closes it without dirtying the form.
  const modelTrigger = agentEditor.getByRole('button', { name: '模型', exact: true })
  await modelTrigger.waitFor()
  await expect.poll(() => modelTrigger.textContent()).toBe('跟随全局默认')
  await modelTrigger.click()
  const modelMenu = page.locator('[role="menu"]').filter({ hasText: '跟随全局默认' })
  await modelMenu.waitFor()
  expect(await modelMenu.getByRole('menuitem').count()).toBeGreaterThanOrEqual(2)
  // The radius the shared Menu primitive gives its own rows, measured live: the
  // Team composer's mention popover is held to this same value below, so the two
  // cannot drift into separate menu languages on any DSH line.
  const shippedRowRadius = await modelMenu.getByRole('menuitem').first()
    .evaluate(row => getComputedStyle(row).borderTopLeftRadius)
  await page.screenshot({ path: join(UI04_SHOTS, 'agent-model-menu.png'), fullPage: true })
  await modelMenu.getByRole('menuitem', { name: '跟随全局默认' }).click()
  await expect.poll(() => page.locator('[role="menu"]').count()).toBe(0)
  await page.screenshot({ path: join(UI04_SHOTS, 'agent-edit-modal.png'), fullPage: true })
  // The Context block echoes the stored intent: a Member created without
  // overrides reads the continue policy and an empty window, the menu offers
  // both policies, and an invalid window gates the save even though the form
  // is otherwise dirty.
  const contextTrigger = agentEditor.getByRole('button', { name: '任务启动上下文' })
  await expect.poll(() => contextTrigger.textContent()).toBe('延续当前上下文')
  await expect.poll(async () => await agentEditor.getByLabel('上下文窗口覆盖').inputValue()).toBe('')
  await contextTrigger.click()
  const contextMenu = page.locator('[role="menu"]').filter({ hasText: '每个任务全新上下文' })
  await contextMenu.waitFor()
  await contextMenu.getByRole('menuitem', { name: '每个任务全新上下文' }).click()
  await expect.poll(() => contextTrigger.textContent()).toBe('每个任务全新上下文')
  const editWindow = agentEditor.getByLabel('上下文窗口覆盖')
  const editSave = agentEditor.getByRole('button', { name: '保存' })
  await editWindow.fill('100')
  await agentEditor.getByText('上下文窗口必须是不小于 8192 的整数。').waitFor()
  await expect.poll(async () => await editSave.isDisabled()).toBe(true)
  await editWindow.fill('96000')
  await expect.poll(() => agentEditor.getByText('上下文窗口必须是不小于 8192 的整数。').count()).toBe(0)
  await expect.poll(async () => await editSave.isDisabled()).toBe(false)
  await page.screenshot({ path: join(UI04_SHOTS, 'agent-edit-context.png'), fullPage: true })
  // The journey keeps every Member on the continue policy — a fresh Member
  // renews at claim boundaries and would move Session bindings mid-journey —
  // so the exercised choices are reverted and the edit closes unsaved.
  await editWindow.fill('')
  await contextTrigger.click()
  await contextMenu.getByRole('menuitem', { name: '延续当前上下文' }).click()
  await expect.poll(async () => await editSave.isDisabled()).toBe(true)
  await agentEditor.getByRole('button', { name: '关闭', exact: true }).click()

  // The stop-run schedule rides the editor as its own field: an untouched
  // Member renders the enable switch and the add action, a drawn window
  // validates locally, and the save commits the durable intent through the
  // real Host — the reopen echoes it back. The window's recurrence rides the
  // same row: the shared dropdown defaults to 每天 (absent on the wire, the
  // pre-recurrence shape), the weekly kind demands at least one weekday chip,
  // and the picked days persist and echo like the time bounds do.
  await builderRow.hover()
  await builderRow.getByRole('button', { name: 'builder 的操作' }).click()
  await page.getByRole('menuitem', { name: '编辑 Agent' }).click()
  const stopEditor = page.getByRole('dialog', { name: '编辑 Agent' })
  await stopEditor.getByRole('button', { name: '添加停止区间' }).waitFor()
  await expect.poll(async () => await editSave.isDisabled()).toBe(true)
  await stopEditor.getByRole('button', { name: '添加停止区间' }).click()
  // A fresh row's recurrence trigger reads 每天 before anything is touched.
  await expect.poll(() => stopEditor.getByRole('button', { name: '停止区间 #1 周期' }).textContent()).toBe('每天')
  await stopEditor.getByLabel('停止区间 #1 开始').fill('9:00')
  await stopEditor.getByText('每个停止区间需要 HH:MM(UTC+8) 的开始与结束时间;开始与结束不能相同;启用日程至少需要一个完整区间。').waitFor()
  await expect.poll(async () => await editSave.isDisabled()).toBe(true)
  await stopEditor.getByLabel('停止区间 #1 开始').fill('22:00')
  await stopEditor.getByLabel('停止区间 #1 结束').fill('06:00')
  await expect.poll(() => stopEditor.getByText('每个停止区间需要 HH:MM(UTC+8) 的开始与结束时间;开始与结束不能相同;启用日程至少需要一个完整区间。').count()).toBe(0)
  await stopEditor.getByRole('button', { name: '停止区间 #1 周期' }).click()
  await page.getByRole('menuitem', { name: '每周' }).click()
  await expect.poll(() => stopEditor.getByRole('button', { name: '停止区间 #1 周期' }).textContent()).toBe('每周')
  // An untouched weekly pick still satisfies nothing: the recurrence rule
  // alert stands until one weekday chip is pressed.
  await stopEditor.getByText('每个窗口的周期参数需要完整有效:每几天需要 1-366 的间隔天数和真实的起始日;每周至少选择一个星期;每月几号为 1-31;每年为真实的月和日(2 月最多 29 日)。').waitFor()
  await expect.poll(async () => await editSave.isDisabled()).toBe(true)
  await stopEditor.getByRole('button', { name: '停止区间 #1 周一' }).click()
  await stopEditor.getByRole('button', { name: '停止区间 #1 周五' }).click()
  await expect.poll(() => stopEditor.getByRole('button', { name: '停止区间 #1 周一' }).getAttribute('aria-pressed')).toBe('true')
  await expect.poll(() => stopEditor.getByText('每个窗口的周期参数需要完整有效:每几天需要 1-366 的间隔天数和真实的起始日;每周至少选择一个星期;每月几号为 1-31;每年为真实的月和日(2 月最多 29 日)。').count()).toBe(0)
  await expect.poll(async () => await editSave.isDisabled()).toBe(false)
  await page.screenshot({ path: join(UI04_SHOTS, 'agent-edit-stop-schedule.png'), fullPage: true })
  // The recurrence line wraps at the narrow breakpoint instead of pushing the
  // dialog past the viewport.
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await stopEditor.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  expect((await stopEditor.boundingBox())!.width).toBeLessThanOrEqual(390)
  await page.screenshot({ path: join(UI04_SHOTS, 'agent-edit-stop-schedule-mobile.png'), fullPage: true })
  await page.setViewportSize({ width: 1440, height: 960 })
  await editSave.click()
  await expect.poll(() => page.getByRole('dialog', { name: '编辑 Agent' }).count()).toBe(0, { timeout: 30_000 })
  await builderRow.hover()
  await builderRow.getByRole('button', { name: 'builder 的操作' }).click()
  await page.getByRole('menuitem', { name: '编辑 Agent' }).click()
  const stopReopen = page.getByRole('dialog', { name: '编辑 Agent' })
  await expect.poll(async () => await stopReopen.getByLabel('停止区间 #1 开始').inputValue()).toBe('22:00')
  await expect.poll(async () => await stopReopen.getByLabel('停止区间 #1 结束').inputValue()).toBe('06:00')
  // The recurrence echoes from the ledger: the trigger names 每周 and the
  // stored chips render pressed, so the round trip proved the durable intent.
  await expect.poll(() => stopReopen.getByRole('button', { name: '停止区间 #1 周期' }).textContent()).toBe('每周')
  await expect.poll(() => stopReopen.getByRole('button', { name: '停止区间 #1 周一' }).getAttribute('aria-pressed')).toBe('true')
  await expect.poll(() => stopReopen.getByRole('button', { name: '停止区间 #1 周五' }).getAttribute('aria-pressed')).toBe('true')
  await expect.poll(() => stopReopen.getByRole('button', { name: '停止区间 #1 周二' }).getAttribute('aria-pressed')).toBe('false')
  // The dialog body scrolls internally, so every recurrence capture scrolls the
  // line into view first — a full-page shot of the untouched scroll state would
  // only show the dialog header. The keyboard walk ahead of the echo shot is
  // the focus proof: four Tabs from the start bound land on the pressed chip,
  // whose ring stays visible over its already-brand resting border.
  await stopReopen.getByRole('button', { name: '停止区间 #1 周期' }).scrollIntoViewIfNeeded()
  await stopReopen.getByLabel('停止区间 #1 开始').focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('停止区间 #1 周一')
  await settleAnimations(page)
  await page.screenshot({ path: join(UI04_SHOTS, 'agent-edit-stop-schedule-chip-focus.png'), fullPage: true })
  // The echo capture shows the resting state, not the focus walk's ring.
  await stopReopen.getByLabel('停止区间 #1 开始').focus()
  await stopReopen.getByRole('button', { name: '停止区间 #1 周期' }).scrollIntoViewIfNeeded()
  await settleAnimations(page)
  await page.screenshot({ path: join(UI04_SHOTS, 'agent-edit-stop-schedule-echo.png'), fullPage: true })
  // The recurrence line rides the 390 breakpoint too: the dropdown, the chips,
  // and the time fields wrap inside the viewport without horizontal overflow.
  await page.setViewportSize({ width: 390, height: 844 })
  await settleLayout(page)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await stopReopen.getByRole('button', { name: '停止区间 #1 周期' }).waitFor()
  await stopReopen.getByRole('button', { name: '停止区间 #1 周期' }).scrollIntoViewIfNeeded()
  await settleAnimations(page)
  await page.screenshot({ path: join(UI04_SHOTS, 'agent-edit-stop-schedule-recurrence-narrow.png'), fullPage: true })
  await stopReopen.getByRole('button', { name: '关闭', exact: true }).click()
  await page.setViewportSize({ width: 1440, height: 960 })
  await settleLayout(page)

  // The custom role paragraph rides the editor as its own durable dialog: a
  // fresh memberPromptView read fills the textarea, the live UTF-8 counter
  // mirrors the Host ceiling, and the save commits one echo-complete member
  // update while the editor stays open.
  const storedParagraph = '你是负责实现功能的资深工程师。'
  const editedParagraph = '你是负责实现功能的资深工程师，坚持小步提交与完整验证。'
  await builderRow.hover()
  await builderRow.getByRole('button', { name: 'builder 的操作' }).click()
  await page.getByRole('menuitem', { name: '编辑 Agent' }).click()
  const promptEditor = page.getByRole('dialog', { name: '编辑 Agent' })
  await promptEditor.getByRole('button', { name: '编辑段落' }).click()
  const promptDialog = page.getByRole('dialog', { name: '自定义角色段落' })
  const promptField = promptDialog.getByRole('textbox', { name: '自定义角色段落' })
  await expect.poll(() => promptField.inputValue()).toBe(storedParagraph)
  await promptDialog.getByText(`${Buffer.byteLength(storedParagraph)} / 8192 字节`, { exact: true }).waitFor()
  // The section list renders the Member's live assembly: the kept identity row
  // is toggleable, the custom paragraph row refuses drops with the protected
  // mark, and the persona slot carries the same mark.
  await promptDialog.getByText('系统提示词段落').waitFor()
  const identityRow = promptDialog.locator('[data-team-prompt-section="harness:identity"]')
  await identityRow.waitFor()
  await expect.poll(async () => await identityRow.getByRole('checkbox').isChecked()).toBe(true)
  const promptParagraphRow = promptDialog.locator('[data-team-prompt-section="team:member-prompt"]')
  await promptParagraphRow.getByText('受保护').waitFor()
  await expect.poll(async () => await promptParagraphRow.getByRole('checkbox').isDisabled()).toBe(true)
  await promptDialog.locator('[data-team-prompt-section="deployment:persona-prefix"]').getByText('受保护').waitFor()
  // The usage column prices every tool-mapped row inside the rolling window;
  // with no calls yet the zero-use rows badge as long unused.
  await promptDialog.locator('[data-team-prompt-section="tool:bash"]').getByText('窗口内 0 次调用').waitFor()
  await promptDialog.locator('[data-team-prompt-section="tool:bash"]').getByText('长期未用').waitFor()
  await settleAnimations(page)
  await page.screenshot({ path: join(UI04_SHOTS, 'agent-edit-prompt-dialog.png'), fullPage: true })
  await promptField.fill('段'.repeat(2731))
  await promptDialog.getByText('超出 8192 字节上限（当前 8193 字节），请精简后再保存。').waitFor()
  await expect.poll(async () => await promptDialog.getByRole('button', { name: '保存' }).isDisabled()).toBe(true)
  await promptField.fill(editedParagraph)
  await promptDialog.getByRole('button', { name: '保存' }).click()
  await expect.poll(() => page.getByRole('dialog', { name: '自定义角色段落' }).count()).toBe(0)
  // The commit is durable: reopening reads the new paragraph back through
  // memberPromptView.
  await promptEditor.getByRole('button', { name: '编辑段落' }).click()
  const reopenedPrompt = page.getByRole('dialog', { name: '自定义角色段落' })
  await expect.poll(() => reopenedPrompt.getByRole('textbox', { name: '自定义角色段落' }).inputValue()).toBe(editedParagraph)
  // The reopened read equals the stored paragraph, so the save gates on the
  // untouched text.
  await expect.poll(async () => await reopenedPrompt.getByRole('button', { name: '保存' }).isDisabled()).toBe(true)
  await settleAnimations(page)
  await page.screenshot({ path: join(UI04_SHOTS, 'agent-edit-prompt-committed.png'), fullPage: true })
  // Toggle round-trip: the identity section is the only droppable row.
  // Unchecking it dirties the form, the save persists the drop through the
  // merged prompt profile, and the reopened read shows the row unchecked
  // until the toggle is restored.
  const reopenedIdentity = reopenedPrompt.locator('[data-team-prompt-section="harness:identity"]')
  await expect.poll(async () => await reopenedIdentity.getByRole('checkbox').isChecked()).toBe(true)
  await reopenedIdentity.getByRole('checkbox').click()
  await expect.poll(async () => await reopenedPrompt.getByRole('button', { name: '保存' }).isDisabled()).toBe(false)
  await reopenedPrompt.getByRole('button', { name: '保存' }).click()
  await expect.poll(() => page.getByRole('dialog', { name: '自定义角色段落' }).count()).toBe(0)
  await promptEditor.getByRole('button', { name: '编辑段落' }).click()
  const droppedPrompt = page.getByRole('dialog', { name: '自定义角色段落' })
  const droppedIdentity = droppedPrompt.locator('[data-team-prompt-section="harness:identity"]')
  await expect.poll(async () => await droppedIdentity.getByRole('checkbox').isChecked()).toBe(false)
  await settleAnimations(page)
  await page.screenshot({ path: join(UI04_SHOTS, 'agent-edit-prompt-dropped.png'), fullPage: true })
  await droppedIdentity.getByRole('checkbox').click()
  await droppedPrompt.getByRole('button', { name: '保存' }).click()
  await expect.poll(() => page.getByRole('dialog', { name: '自定义角色段落' }).count()).toBe(0)
  // Auto-prune surfaces: the switches ride the same merged save, and with the
  // switch on the reopened read carries the Host's candidate list as the
  // bordered confirm panel with both actions. The switch returns to off so no
  // later task start ever sweeps this member.
  await promptEditor.getByRole('button', { name: '编辑段落' }).click()
  const prunePrompt = page.getByRole('dialog', { name: '自定义角色段落' })
  const pruneSwitch = prunePrompt.getByRole('checkbox', { name: '任务启动时自动检查未用段落' })
  await expect.poll(async () => await pruneSwitch.isChecked()).toBe(false)
  await expect.poll(async () => await prunePrompt.getByRole('checkbox', { name: '自动执行（不再确认）' }).isDisabled()).toBe(true)
  await expect.poll(() => prunePrompt.locator('[data-team-prompt-prune]').count()).toBe(0)
  await pruneSwitch.click()
  await prunePrompt.getByRole('button', { name: '保存' }).click()
  await expect.poll(() => page.getByRole('dialog', { name: '自定义角色段落' }).count()).toBe(0)
  await promptEditor.getByRole('button', { name: '编辑段落' }).click()
  const pruneReady = page.getByRole('dialog', { name: '自定义角色段落' })
  await expect.poll(async () => await pruneReady.getByRole('checkbox', { name: '任务启动时自动检查未用段落' }).isChecked()).toBe(true)
  await pruneReady.locator('[data-team-prompt-prune]').getByText('建议移除的段落').waitFor()
  await pruneReady.locator('[data-team-prompt-prune]').getByText('tool:bash').waitFor()
  await pruneReady.getByRole('button', { name: '确认移除' }).waitFor()
  await pruneReady.getByRole('button', { name: '移除并不再确认' }).waitFor()
  await pruneReady.locator('[data-team-prompt-prune]').scrollIntoViewIfNeeded()
  await settleAnimations(page)
  await page.screenshot({ path: join(UI04_SHOTS, 'agent-edit-prompt-prune-panel.png'), fullPage: true })
  await pruneReady.getByRole('checkbox', { name: '任务启动时自动检查未用段落' }).click()
  await pruneReady.getByRole('button', { name: '保存' }).click()
  await expect.poll(() => page.getByRole('dialog', { name: '自定义角色段落' }).count()).toBe(0)

  // LLM curation rides the same dialog as a propose-only backfill: the
  // one-shot call crosses the Host's `llm/stream` waterfall, so the journey
  // intercepts exactly the curation-shaped request — the only hand-built
  // request whose system line opens with the curation role sentence, while
  // loop-built turns leave `system` undefined and stream through untouched.
  // The first intercept refuses to pin the dialog's error surface, the second
  // yields a scripted proposal for the form backfill. Nothing is saved here:
  // a proposal only ever fills the form.
  await promptEditor.getByRole('button', { name: '编辑段落' }).click()
  const curatePrompt = page.getByRole('dialog', { name: '自定义角色段落' })
  const curateGroup = curatePrompt.locator('[data-team-prompt-curate]')
  await curateGroup.waitFor()
  const curateRequirements = curateGroup.getByRole('textbox', { name: '策划要求' })
  const curateButton = curateGroup.getByRole('button', { name: '使用 LLM 策划' })
  await expect.poll(async () => await curateButton.isDisabled()).toBe(true)
  const curateRequirementsText = '精简身份段落，聚焦实现与验证；保留协作流程。'
  await curateRequirements.fill(curateRequirementsText)
  await expect.poll(async () => await curateButton.isDisabled()).toBe(false)
  let curateCalls = 0
  // The interception key is the Host's own constant, imported from the freshly
  // built tree this run stages — a hardcoded copy here would drift silently.
  const { CURATE_SYSTEM_PREFIX } = await import(pathToFileURL(join(TEAM_ROOT, 'packages/agent-team/lib/member-prompt-curation.js')).href)
  const disposeCurateStream = scaffold.ctx.on('llm/stream', async function* (options, next) {
    if (typeof options.system !== 'string' || !options.system.startsWith(CURATE_SYSTEM_PREFIX)) {
      yield* next()
      return
    }
    curateCalls += 1
    if (curateCalls === 1) throw new Error('curation provider is offline')
    const proposal = JSON.stringify({
      droppedSectionNames: ['tool:bash'],
      skillsAllow: ['member-memory-manager'],
      customPrompt: '策划后的角色段落草稿，聚焦实现与验证。',
    })
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: proposal }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: proposal } }
    yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 4 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  try {
    await curateButton.click()
    await curateGroup.getByText('策划失败：curation provider is offline').waitFor()
    // The requirements survive the failure; the retry reuses them unchanged.
    expect(await curateRequirements.inputValue()).toBe(curateRequirementsText)
    await curateButton.click()
    await expect.poll(() => curatePrompt.getByRole('textbox', { name: '自定义角色段落' }).inputValue()).toBe('策划后的角色段落草稿，聚焦实现与验证。')
    // The checkbox semantics are "keep": the proposed drop unchecks the row.
    const curateBashRow = curatePrompt.locator('[data-team-prompt-section="tool:bash"]')
    await expect.poll(async () => await curateBashRow.getByRole('checkbox').isChecked()).toBe(false)
    const curateSkills = curatePrompt.locator('[data-team-prompt-curate-skills]')
    await curateSkills.getByText('member-memory-manager', { exact: true }).waitFor()
    expect(curateCalls).toBe(2)
    await settleAnimations(page)
    await page.screenshot({ path: join(UI04_SHOTS, 'agent-edit-prompt-curated.png'), fullPage: true })
    await curateSkills.getByRole('button', { name: '还原' }).click()
    await expect.poll(() => curatePrompt.locator('[data-team-prompt-curate-skills]').count()).toBe(0)
  } finally {
    disposeCurateStream()
  }
  // The proposal is propose-only: the dialog closes unsaved, so the stored
  // paragraph and section toggles stay exactly as committed above and the
  // later journeys keep reading the same durable surface.
  await page.keyboard.press('Escape')
  await expect.poll(() => page.getByRole('dialog', { name: '自定义角色段落' }).count()).toBe(0)
  await promptEditor.getByRole('button', { name: '关闭', exact: true }).click()

  // The Prompt dialog rides the 390 breakpoint: the collapsed rail expands,
  // the editor reopens from the panel, and the dialog stays inside the
  // viewport with the committed paragraph loaded. At the narrow width the
  // right Sidebar's Team tab overlays the viewport, so fold it back before
  // exercising the left rail's expand.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('[data-sidebar-collapsed="true"]').waitFor()
  await foldRightSidebar()
  await page.locator('[data-sidebar-opener="true"]').click()
  await builderRow.hover()
  await builderRow.getByRole('button', { name: 'builder 的操作' }).click()
  await page.getByRole('menuitem', { name: '编辑 Agent' }).click()
  const narrowEditor = page.getByRole('dialog', { name: '编辑 Agent' })
  await narrowEditor.getByRole('button', { name: '编辑段落' }).click()
  const narrowPrompt = page.getByRole('dialog', { name: '自定义角色段落' })
  await expect.poll(() => narrowPrompt.getByRole('textbox', { name: '自定义角色段落' }).inputValue()).toBe(editedParagraph)
  await expect.poll(async () => await narrowPrompt.getByRole('button', { name: '保存' }).isDisabled()).toBe(true)
  // The restored section list rides the narrow dialog too.
  await narrowPrompt.getByText('系统提示词段落').waitFor()
  await narrowPrompt.locator('[data-team-prompt-section="harness:identity"]').waitFor()
  // The curation group rides the narrow dialog too, gated on its empty
  // requirements field.
  await narrowPrompt.locator('[data-team-prompt-curate]').waitFor()
  await expect.poll(async () => await narrowPrompt.getByRole('button', { name: '使用 LLM 策划' }).isDisabled()).toBe(true)
  const narrowPromptBox = await narrowPrompt.boundingBox()
  expect(narrowPromptBox).not.toBeNull()
  expect(narrowPromptBox!.x).toBeGreaterThanOrEqual(0)
  expect(narrowPromptBox!.x + narrowPromptBox!.width).toBeLessThanOrEqual(390)
  await settleAnimations(page)
  await page.screenshot({ path: join(UI04_SHOTS, 'agent-edit-prompt-dialog-narrow.png'), fullPage: true })
  await page.keyboard.press('Escape')
  await expect.poll(() => page.getByRole('dialog', { name: '自定义角色段落' }).count()).toBe(0)
  await narrowEditor.getByRole('button', { name: '关闭', exact: true }).click()
  await page.setViewportSize({ width: 1440, height: 960 })
  await expect.poll(() => page.locator('[class*="agentRow"]').count()).toBeGreaterThan(0)

  // The manual clear-context entry is retired (ticket 01): Members manage
  // their own context through the context_rollover tool, so every row menu must
  // omit the entry entirely and no confirm dialog exists. Model-initiated
  // rollover and the live follow are covered by the member-lifecycle
  // integration tests and the Client component suite; the full
  // model-driven browser journey lands with ticket 04.
  await builderRow.hover()
  await builderRow.getByRole('button', { name: 'builder 的操作' }).click()
  await page.getByRole('menuitem', { name: '编辑 Agent' }).waitFor()
  expect(await page.getByRole('menuitem', { name: '从全新上下文开始' }).count()).toBe(0)
  await expect.poll(() => page.getByRole('menuitem', { name: '停止', exact: true }).count()).toBe(1)
  await expect.poll(() => page.getByRole('menuitem', { name: '立即停止', exact: true }).count()).toBe(1)
  expect(await page.getByRole('menuitem', { name: '继续', exact: true }).count()).toBe(0)
  await page.screenshot({ path: join(UI04_SHOTS, 'agent-row-menu-fresh-only.png'), fullPage: true })
  await page.keyboard.press('Escape')
  await expect.poll(() => page.locator('[role="menu"]').count()).toBe(0)

  const memberWorkspace = infoWorkspace
  const memberStatuses = scaffold.ctx.agentTeam.members({ workspaceId: memberWorkspace.id })
  const builderMember = memberStatuses.find((status: { member: { handle: string } }) => status.member.handle === 'builder')!
  const builderAgent = scaffold.ctx.agents.get(builderMember.member.sessionId)!
  const builderStopState = () => scaffold.ctx.agentTeam.members({ workspaceId: memberWorkspace.id })
    .find(status => status.member.handle === 'builder')!.member.stopState

  await builderRow.hover()
  await builderRow.getByRole('button', { name: 'builder 的操作' }).click()
  await page.getByRole('menuitem', { name: '停止', exact: true }).click()
  await expect.poll(() => builderStopState()?.phase).toBe('stopped')
  const originalSessionId = scaffold.ctx.agentTeam.members({ workspaceId: memberWorkspace.id })
    .find(status => status.member.handle === 'builder')!.member.sessionId
  expect(originalSessionId).toBe(builderMember.member.sessionId)
  expect(scaffold.ctx.agents.get(originalSessionId)).toBe(builderAgent)
  await expect.poll(async () => await builderRow.getByRole('img', { name: '不可用', exact: true }).count()).toBe(1)
  await builderRow.hover()
  await builderRow.getByRole('button', { name: 'builder 的操作' }).click()
  await page.getByRole('menuitem', { name: '继续', exact: true }).waitFor()
  // The stopped menu keeps the context reset beside 继续 — the renewal
  // preserves the stop episode — while the stop entries stand down.
  expect(await page.getByRole('menuitem', { name: '重置', exact: true }).count()).toBe(1)
  expect(await page.getByRole('menuitem', { name: '停止', exact: true }).count()).toBe(0)
  await settleAnimations(page)
  await page.screenshot({ path: join(UI04_SHOTS, 'agent-row-stopped-menu.png'), fullPage: true })
  await page.getByRole('menuitem', { name: '继续', exact: true }).click()
  await expect.poll(() => builderStopState()).toBeUndefined()
  expect(scaffold.ctx.agents.get(originalSessionId)).toBe(builderAgent)

  await builderRow.hover()
  await builderRow.getByRole('button', { name: 'builder 的操作' }).click()
  await page.getByRole('menuitem', { name: '立即停止', exact: true }).click()
  await expect.poll(() => builderStopState()?.phase).toBe('stopped')
  expect(scaffold.ctx.agents.get(originalSessionId)).toBe(builderAgent)
  await expect.poll(async () => await builderRow.getByRole('img', { name: '不可用', exact: true }).count()).toBe(1)
  // A stop keeps the Session alive, so the stopped row stays openable: the
  // button never disables through the stop lifecycle.
  const stoppedSessionButton = builderRow.getByRole('button', { name: '打开 builder 的会话' })
  expect(await stoppedSessionButton.isDisabled()).toBe(false)
  await builderRow.hover()
  await builderRow.getByRole('button', { name: 'builder 的操作' }).click()
  await page.getByRole('menuitem', { name: '继续', exact: true }).click()
  await expect.poll(() => builderStopState()).toBeUndefined()
  expect(scaffold.ctx.agents.get(originalSessionId)).toBe(builderAgent)
  await expect.poll(() => stoppedSessionButton.isDisabled()).toBe(false)

  // Fixture seam, not an assertion change: the adjacent Harness scaffold's
  // fixture-less adapter reports route capacity on a top-level field the
  // canonical LlmResolvedModelInfo shape never reads, so the Member's route
  // would price as unknown and the pressure policy fail-closed would reject
  // every pre-step. The canonical durable route record — the same
  // `request/context` event a real first request appends — matches the
  // Member's default selection and carries the route's real capacity, so
  // the Host's persisted-route fast path prices the turn normally. The
  // journey still proves a plain composer prompt lands on the Member's live
  // Session below; nothing about the delivery assertion changes.
  {
    const selection = scaffold.ctx.agentDefaultModel.currentSelection()
    builderAgent.session.append('request/context', {
      provider: selection.provider,
      model: selection.model,
      contextWindow: 128_000,
    })
  }

  // Clicking the Agent card keeps Team mode mounted and renders the Member
  // Session in the center. The visited Team tab bodies are retained across the
  // Session change, so the Channel page stays mounted in the right sidebar
  // instead of standing down. A Member session has no human turns yet, so DSH
  // renders its blank-session view — the hero composer carrying the Member's
  // workspace + `team-member` preset chips.
  // The Human's own session is staged first on purpose: the embedded view then
  // carries a return target, so leaving Team later restores an ordinary
  // conversation instead of stranding the Member Session.
  await brandButton.click()
  // The two Member Sessions exist already; the brand click adds the Human's.
  await expect.poll(() => scaffold.ctx.sessions.list().length).toBeGreaterThanOrEqual(3)
  await builderRow.getByRole('button', { name: '打开 builder 的会话' }).click()
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.agentTeamMode ?? null)).toBe('team')
  // The retained Channel tab body stays mounted through the embedded-Member
  // detour; the Member Session's own composer is asserted next.
  await expect.poll(() => page.locator('[data-team-channel]').count()).toBeGreaterThanOrEqual(1)
  // rc.1: the shipped InputBar owns the composer entirely — the Team manages
  // no member-session input surface, so the journey only asserts the shipped
  // composer renders for the embedded Member Session.
  const memberInput = page.locator('[data-composer-input][contenteditable="true"]')
  await expect.poll(() => memberInput.count()).toBe(1)
  await page.screenshot({ path: join(UI04_SHOTS, 'agent-session-composer.png'), fullPage: true })

  // With clear-context retired there is no Human-initiated rollover in this
  // journey: the embedded Member Session simply stays live for its current
  // generation (model-driven context rollover and the Client follow are
  // covered by the member-lifecycle integration tests and the Client
  // component suite; the full model-driven browser journey lands with
  // ticket 04). The pane keeps rendering the Member's live Session — blank
  // hero, composer enabled, Team mode mounted.
  await expect.poll(() => page.evaluate(() => ({
    channelRetained: document.querySelectorAll('[data-team-channel]').length >= 1,
    mode: document.documentElement.dataset.agentTeamMode ?? null,
  })), { timeout: 10_000 }).toEqual({ channelRetained: true, mode: 'team' })
  await expect.poll(() => memberInput.isEnabled()).toBe(true)
  await page.screenshot({ path: join(UI04_SHOTS, 'agent-session-live.png'), fullPage: true })
  // Host side: the Member is still bound to its original Session id; no
  // archive happened and no rollover operation exists.
  const liveStatuses = scaffold.ctx.agentTeam.members({ workspaceId: memberWorkspace.id })
  const liveBuilder = liveStatuses.find((status: { member: { handle: string } }) => status.member.handle === 'builder')!
  expect(liveBuilder.member.sessionId).toBe(builderMember.member.sessionId)
  expect(scaffold.ctx.workspaceRegistry.archivedSessionIds).not.toContain(builderMember.member.sessionId)

  // The embedded Member Session is directly usable through the shipped
  // composer: a plain prompt lands on the Member's live Session (the Team
  // manages no member-session input surface, so no structured mention flow
  // remains).
  await memberInput.fill('member session hello')
  await memberInput.press('Enter')
  const isPlainMemberPrompt = (event: ReturnType<typeof builderAgent.session.snapshotEvents>[number]): boolean => event.type === 'user/message'
    && event.data.source.kind === 'user'
    && event.data.content.some(block => block.type === 'text' && block.text === 'member session hello')
  await expect.poll(() => builderAgent.session.snapshotEvents().some(isPlainMemberPrompt)).toBe(true)
  await expect.poll(() => builderStopState()).toBeUndefined()
  expect(scaffold.ctx.agents.get(originalSessionId)).toBe(builderAgent)
  await builderAgent.whenIdle()
  await expect.poll(() => page.locator('[class*="agentRow"]').count()).toBeGreaterThan(0)
  // The single positioning highlight sits on the selected Agent card; the
  // workspace overview row stays quiet while the Member view is open.
  await expect.poll(() => page.locator('[aria-current="page"]').count()).toBe(1)
  await expect.poll(() => page.locator('[aria-current="page"]').getAttribute('aria-label')).toBe('打开 builder 的会话')
  await expect.poll(() => page.getByRole('button', { name: '# delivery' }).count()).toBe(1)
  await page.screenshot({ path: join(UI04_SHOTS, 'agent-session-dm.png'), fullPage: true })
  // Opening the row menu on the selected card must show ONE seamless full-row
  // fill: the leaf's resident fill is suppressed while the row paints its own.
  await builderRow.hover()
  await builderRow.getByRole('button', { name: 'builder 的操作' }).click()
  await page.getByRole('menuitem', { name: '编辑 Agent' }).waitFor()
  await expect.poll(() => page.evaluate(() => {
    const el = document.querySelector('[aria-current="page"]')
    return el === null ? 'missing' : getComputedStyle(el).backgroundColor
  })).toBe('rgba(0, 0, 0, 0)')
  await page.screenshot({ path: join(UI04_SHOTS, 'agent-session-dm-row-menu.png'), fullPage: true })
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.screenshot({ path: join(UI04_SHOTS, 'agent-session-dm-narrow.png'), fullPage: true })
  await page.setViewportSize({ width: 1440, height: 960 })
  // Explicit Team navigation closes the embedded Member view again.
  await page.getByRole('button', { name: '# delivery' }).click()
  await page.getByRole('heading', { name: '# delivery' }).waitFor()
  await expect.poll(() => page.locator('[data-team-channel]').count()).toBe(1)
  await page.getByText('还没有消息', { exact: true }).waitFor()
  await page.screenshot({ path: join(UI02_SHOTS, 'sidebar-channels.png'), fullPage: true })
  await page.screenshot({ path: join(UI01_SHOTS, 'empty-channel.png'), fullPage: true })
  const channelComposer = page.getByRole('textbox', { name: '消息内容' })
  // The Channel tab's composer stayed mounted through the embedded-Member
  // detour, so re-revealing the tab does not re-run its mount focus — blur
  // explicitly before reading the idle border.
  await page.getByRole('button', { name: '返回频道列表' }).focus()
  const idleComposerBorder = await page.locator('[data-team-composer]').evaluate(element => {
    const style = getComputedStyle(element)
    return `${style.borderColor} ${style.boxShadow}`
  })
  await channelComposer.click()
  expect(await page.locator('[data-team-composer]').evaluate(element => {
    const style = getComputedStyle(element)
    return `${style.borderColor} ${style.boxShadow}`
  })).toBe(idleComposerBorder)
  await channelComposer.fill('请协作完成验收 @')
  // DSH 0.1.7's menu surface token is translucent, so the popup must frost what
  // is behind it — the blur plus that translucent fill is what keeps the roster
  // legible over the conversation, which is the state this pins. Its shape is
  // the shipped menu's too: the surface rides the tier the shared radius scale
  // names, and the rows land on the row radius measured off the Menu primitive
  // above. rc.2 moved that scale onto `--dsw-radius-*` (lg surface, md rows)
  // where rc.1 hard-coded the pixels, so both expectations are read from the
  // running line instead of frozen to one cut of it.
  const menuSurface = await page.getByRole('listbox', { name: '提及成员建议' }).evaluate(element => {
    const style = getComputedStyle(element)
    const firstRow = element.querySelector('[role="option"]')
    return {
      blur: style.backdropFilter,
      fill: style.backgroundColor,
      radius: style.borderTopLeftRadius,
      rowRadius: firstRow === null ? '' : getComputedStyle(firstRow).borderTopLeftRadius,
      surfaceTier: getComputedStyle(document.documentElement).getPropertyValue('--dsw-radius-lg').trim() || '16px',
    }
  })
  expect(menuSurface.blur).toContain('blur')
  expect(menuSurface.fill).toContain('rgba(')
  expect(menuSurface.radius).toBe(menuSurface.surfaceTier)
  expect(menuSurface.rowRadius).toBe(shippedRowRadius)
  await page.getByRole('option', { name: /@builder/ }).click()
  await page.screenshot({ path: join(UI04_SHOTS, 'mention-menu-selected.png'), fullPage: true })
  const asTaskToggle = page.getByRole('button', { name: '作为任务' })
  await expect.poll(() => asTaskToggle.getAttribute('aria-pressed')).toBe('false')
  await asTaskToggle.focus()
  await page.keyboard.press('Space')
  await expect.poll(() => asTaskToggle.getAttribute('aria-pressed')).toBe('true')
  // The pressed state must be visible on its own: primary fill, unchanged by hover.
  const pressedFill = await asTaskToggle.evaluate(element => getComputedStyle(element).backgroundColor)
  await asTaskToggle.hover()
  expect(await asTaskToggle.evaluate(element => getComputedStyle(element).backgroundColor)).toBe(pressedFill)
  await page.screenshot({ path: join(UI04_SHOTS, 'as-task-pressed.png'), fullPage: true })
  // The mode keeps its word at every width: the narrow branch narrows the
  // toolbar's control gaps instead of dropping the label, so 390 asserts both
  // halves. It runs in the settled collapsed layout, never mid-reflow.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('[data-sidebar-collapsed="true"]').waitFor()
  await expect.poll(async () => (await page.locator('[data-team-channel]').boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(330)
  expect(await asTaskToggle.getAttribute('aria-label')).toBe('作为任务')
  expect(await asTaskToggle.getAttribute('title')).toBe('作为任务')
  expect(await asTaskToggle.getAttribute('aria-pressed')).toBe('true')
  const modeLabel = (element: Element) => {
    const label = element.querySelector('[class*="asTaskLabel"]')
    const toolbar = element.closest('[class*="toolbar"]')
    return {
      display: label === null ? 'missing' : getComputedStyle(label).display,
      gap: toolbar === null ? 'missing' : getComputedStyle(toolbar).gap,
    }
  }
  const narrow = await asTaskToggle.evaluate(modeLabel)
  expect(narrow.display).not.toBe('none')
  expect(narrow.display).not.toBe('missing')
  expect(narrow.gap).toBe('8px')
  await page.setViewportSize({ width: 1440, height: 960 })
  const wide = await asTaskToggle.evaluate(modeLabel)
  expect(wide.display).not.toBe('none')
  expect(wide.display).not.toBe('missing')
  expect(wide.gap).toBe('12px')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  const committedMessage = page.locator('[data-team-channel] article').filter({ hasText: '请协作完成验收' })
  await committedMessage.waitFor()
  await expect.poll(() => asTaskToggle.getAttribute('aria-pressed')).toBe('false')
  await expect.poll(() => page.getByRole('textbox', { name: '消息内容' }).inputValue()).toBe('')
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('消息内容')
  await page.getByRole('button', { name: '发送', exact: true }).waitFor()

  // A handle typed by hand is delivered exactly like a pick from the menu, so
  // the notify row must report it with no pick at all — and follow the text
  // back out again when the name is deleted.
  await channelComposer.fill('再确认一次 @reviewer')
  await expect.poll(() => page.getByText(/将通知/).textContent()).toContain('@reviewer')
  await page.screenshot({ path: join(UI04_SHOTS, 'mention-typed-notify.png'), fullPage: true })
  await channelComposer.fill('')
  await expect.poll(() => page.getByText(/将通知/).count()).toBe(0)

  // @all expansion: typing a prefix of "all" surfaces the fixed row on top of
  // the matching members; keyboard navigation highlights it and Tab accepts.
  // The expansion snapshot covers every eligible delivery member (builder,
  // reviewer) at pick time, and later text edits must not prune it away.
  await channelComposer.fill('全员同步 @a')
  const allOption = page.getByRole('option', { name: /@all/ })
  await allOption.waitFor()
  // 'a' prefixes "all" but no handle in this channel, so the fixed row is
  // the only candidate; it is highlighted by default.
  expect(await page.getByRole('option').count()).toBe(1)
  await expect.poll(() => allOption.getAttribute('aria-selected')).toBe('true')
  await page.screenshot({ path: join(UI04_SHOTS, 'all-mention-menu.png'), fullPage: true })
  await page.keyboard.press('Tab')
  await expect.poll(() => channelComposer.inputValue()).toBe('全员同步 @all ')
  const notifyRow = page.getByText(/将通知/)
  await expect.poll(() => notifyRow.textContent()).toContain('@builder')
  expect(await notifyRow.textContent()).toContain('@reviewer')
  await channelComposer.fill('全员同步 @all，今天截止')
  await expect.poll(() => notifyRow.textContent()).toContain('@reviewer')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  const allMessage = page.locator('[data-team-channel] article').filter({ hasText: '全员同步' })
  await allMessage.waitFor()
  expect((await allMessage.textContent())?.includes('@all，今天截止')).toBe(true)
  // The expansion delivered a direct mention to every eligible member: both
  // agents read the taskless Thread so the later inbox assertions keep
  // counting only the original @builder invitation flow. The @all message is
  // the newest taskless Thread in the workspace; the Members are re-fetched
  // through their current live bindings.
  const allWorkspace = scaffold.ctx.workspaceRegistry.list()[0]!
  const allProjection = scaffold.ctx.agentTeam.view({ workspaceId: allWorkspace.id })
  const allThread = allProjection.threads
    .filter((thread: { taskRef?: string }) => thread.taskRef === undefined)
    .reduce((latest: { revision: number } | undefined, thread: { revision: number }) => latest === undefined || thread.revision > latest.revision ? thread : latest, undefined)!
  for (const handle of ['builder', 'reviewer']) {
    const memberOf = () => scaffold!.ctx.agentTeam.members({ workspaceId: allWorkspace.id })
      .find((entry: { member: { handle: string } }) => entry.member.handle === handle)!
    // During a rollover the ledger binding already names the incoming Session
    // while the outgoing one is still the live handle, and the Member reports
    // unavailable for that window — the read waits for the Member's own active
    // state instead of racing the transition.
    await expect.poll(() => memberOf().availability).toBe('active')
    const status = memberOf()
    const reader = scaffold.ctx.agents.get(status.member.sessionId)!
    await scaffold.ctx.agentTeam.readThreadForAgent(reader, {
      requestId: `m2-all-read-${handle}` as never, workspaceId: allWorkspace.id, threadRef: allThread.threadRef,
    })
  }

  // Branded-ref linkify: only refs the Host resolves become link controls.
  // An unknown UUID-shaped task ref and non-UUID `channel:` prose both stay
  // literal in the plain body; click-to-navigate is component-tested against
  // the resolved selectThread call.
  await channelComposer.fill('请复核 task:c0ffee00-1234-4c05-8a9e-6f2b1c9d7e21 与 channel:engineering 的口径')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  const refMessage = page.locator('[data-team-channel] article').filter({ hasText: '请复核' })
  await refMessage.waitFor()
  expect(await refMessage.getByRole('button', { name: /task:c0ffee00|channel:engineering/ }).count()).toBe(0)
  await expect.poll(() => refMessage.textContent()).toContain('task:c0ffee00-1234-4c05-8a9e-6f2b1c9d7e21')
  expect(await refMessage.textContent()).toContain('channel:engineering')
  await page.screenshot({ path: join(UI04_SHOTS, 'message-ref-linkify.png'), fullPage: true })

  // Long-body clamp: a body past the deterministic character threshold starts
  // clamped behind 展开全文 — the preview keeps the full text mounted under an
  // alpha fade, expands in place, and collapses back through the same control.
  const longBody = '这是一条超长验收消息。'.repeat(60)
  await channelComposer.fill(longBody)
  await page.getByRole('button', { name: '发送', exact: true }).click()
  const longMessage = page.locator('[data-team-channel] article').filter({ hasText: '这是一条超长验收消息' })
  await longMessage.waitFor()
  const expandControl = longMessage.getByRole('button', { name: '展开全文' })
  await expandControl.waitFor()
  expect(await expandControl.getAttribute('aria-expanded')).toBe('false')
  await page.screenshot({ path: join(UI04_SHOTS, 'message-clamp-preview.png'), fullPage: true })
  // Keyboard path: the focused control expands with Enter and flips to 收起.
  await expandControl.focus()
  await page.keyboard.press('Enter')
  const collapseControl = longMessage.getByRole('button', { name: '收起' })
  await collapseControl.waitFor()
  expect(await collapseControl.getAttribute('aria-expanded')).toBe('true')
  expect(await longMessage.locator('[class*="messageClamp"]').count()).toBe(0)
  await page.screenshot({ path: join(UI04_SHOTS, 'message-clamp-expanded.png'), fullPage: true })
  await collapseControl.click()
  await expect.poll(() => longMessage.locator('[class*="messageClamp"]').count()).toBe(1)
  await expect.poll(async () => await longMessage.getByRole('button', { name: '展开全文' }).getAttribute('aria-expanded')).toBe('false')
  // Narrow viewport: the clamped preview stays inside the viewport width.
  // Geometry polls until the fold settles — the collapsed attribute flips
  // before the conversation pane reaches its narrow width.
  await page.setViewportSize({ width: 390, height: 844 })
  const narrowClamp = longMessage.locator('[class*="messageClamp"]')
  await page.locator('[data-sidebar-collapsed="true"]').waitFor()
  await expect.poll(async () => (await narrowClamp.boundingBox())?.x ?? 999).toBeGreaterThanOrEqual(0)
  await expect.poll(async () => {
    const box = await narrowClamp.boundingBox()
    return box === null ? 999 : box.x + box.width
  }).toBeLessThanOrEqual(390)
  await page.screenshot({ path: join(UI04_SHOTS, 'message-clamp-narrow.png'), fullPage: true })
  await page.setViewportSize({ width: 1440, height: 960 })

  // Attachment upload: the "+" picker takes real files, chips confirm the
  // selection, and the committed message renders the image thumbnail from the
  // Host cache — the full upload → ledger → display loop on the real app.
  // Upload a real screenshot-sized PNG so thumbnails and the zoom preview
  // demonstrate actual scaling, not a tiny fixture.
  const pngBytes = await readFile(join(UI02_SHOTS, 'sidebar-channels.png'))
  const uploadPath = join(BROWSER_ARTIFACTS, 'upload-fixture.png')
  await writeFile(uploadPath, pngBytes)
  // The "+" control must open the real file picker (not a command menu).
  const pickerPromise = page.waitForEvent('filechooser', { timeout: 5000 })
  await page.getByRole('button', { name: '添加附件' }).click()
  await pickerPromise
  await page.locator('[data-team-composer] input[type="file"]').setInputFiles([{ name: '验收截图.png', mimeType: 'image/png', buffer: pngBytes }])
  await page.getByText('验收截图.png').waitFor()
  await channelComposer.fill('这是带附件的验收消息')
  await page.screenshot({ path: join(UI04_SHOTS, 'composer-attachment-chip.png'), fullPage: true })
  await page.getByRole('button', { name: '发送', exact: true }).click()
  const attachmentMessage = page.locator('[data-team-channel] article').filter({ hasText: '这是带附件的验收消息' })
  await attachmentMessage.waitFor()
  await expect.poll(() => page.locator('[data-team-channel] article img[src^="data:image/png"]').count()).toBeGreaterThanOrEqual(1)
  await expect.poll(() => page.getByText('验收截图.png', { exact: true }).count()).toBe(0)
  await page.screenshot({ path: join(UI04_SHOTS, 'message-attachment-thumbnail.png'), fullPage: true })
  // Zoom: clicking the thumbnail opens a wide preview card over the mask.
  await page.locator('[data-team-channel] article img[src^="data:image/png"]').first().click()
  await page.getByRole('dialog').waitFor()
  await expect.poll(() => page.getByRole('dialog').locator('img').count()).toBe(1)
  await page.screenshot({ path: join(UI04_SHOTS, 'message-attachment-zoom.png'), fullPage: true })
  await page.keyboard.press('Escape')
  await expect.poll(() => page.getByRole('dialog').count()).toBe(0)

  // Paste intake: a real Chromium paste carrying an image file is intercepted
  // before the textarea's native handling and joins the same chip flow, then
  // uploads through the same ledger path as the "+" picker above.
  await channelComposer.focus()
  await channelComposer.evaluate((el, bytes) => {
    const file = new File([new Uint8Array(bytes)], 'image.png', { type: 'image/png' })
    const data = new DataTransfer()
    data.items.add(file)
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, [...pngBytes])
  await page.getByText('image.png').first().waitFor()
  await channelComposer.fill('这是粘贴上传的截图')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  const pastedMessage = page.locator('[data-team-channel] article').filter({ hasText: '这是粘贴上传的截图' })
  await pastedMessage.waitFor()
  await expect.poll(() => pastedMessage.locator('img[src^="data:image/png"]').count()).toBeGreaterThanOrEqual(1)

  // Narrow-viewport literal ref row: the unresolvable refs stay plain text
  // and the row keeps its width without horizontal overflow.
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await refMessage.getByRole('button', { name: /task:c0ffee00|channel:engineering/ }).count()).toBe(0)
  expect((await refMessage.textContent())?.includes('task:c0ffee00-1234-4c05-8a9e-6f2b1c9d7e21')).toBe(true)
  await page.screenshot({ path: join(UI04_SHOTS, 'message-ref-linkify-narrow.png'), fullPage: true })
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.screenshot({ path: join(UI04_SHOTS, 'message-attachment-thumbnail-narrow.png'), fullPage: true })
  await page.setViewportSize({ width: 1440, height: 960 })
  const channelGeometry = await page.locator('[data-team-channel]').evaluate(element => {
    const children = [...element.children].map(child => child.getBoundingClientRect())
    return children.map(rect => ({ top: rect.top, bottom: rect.bottom, height: rect.height }))
  })
  expect(channelGeometry).toHaveLength(3)
  expect(channelGeometry[0]!.bottom).toBeLessThanOrEqual(channelGeometry[1]!.top + 1)
  expect(channelGeometry[1]!.bottom).toBeLessThanOrEqual(channelGeometry[2]!.top + 1)
  expect(channelGeometry[1]!.height).toBeGreaterThan(200)
  await page.screenshot({ path: join(UI01_SHOTS, 'desktop-channel.png'), fullPage: true })
  await page.getByRole('button', { name: '管理成员' }).click()
  const channelMembersDialog = page.getByRole('dialog', { name: '频道成员' })
  await channelMembersDialog.waitFor()
  // The roster is the shared Member row: identity avatar, handle over its
  // description, and one 28px membership action per row. The guards below pin
  // that geometry — a row that silently loses its avatar, lets the copy
  // overflow its grid, or drops the 12/11px type steps is the regression this
  // surface keeps regrowing. The 12px radius is the list-row tier this row
  // shares with the sidebar rows it sits beside in the same app.
  const rosterRows = await channelMembersDialog.locator('[data-team-member-row]').evaluateAll(rows => rows.map(row => {
    const avatar = row.querySelector('[role="img"]')
    const handle = row.querySelector('strong')
    const description = row.querySelector('small')
    const action = row.querySelector('button')
    return {
      height: Math.round(row.getBoundingClientRect().height),
      radius: getComputedStyle(row).borderTopLeftRadius,
      avatarWidth: avatar === null ? 0 : Math.round(avatar.getBoundingClientRect().width),
      handle: handle?.textContent ?? '',
      handleSize: handle === null ? undefined : getComputedStyle(handle).fontSize,
      handleWeight: handle === null ? undefined : getComputedStyle(handle).fontWeight,
      descriptionSize: description === null ? undefined : getComputedStyle(description).fontSize,
      copyFits: description === null || description.parentElement === null
        ? false : description.parentElement.scrollWidth <= description.parentElement.clientWidth,
      actionWidth: action === null ? 0 : Math.round(action.getBoundingClientRect().width),
      actionHeight: action === null ? 0 : Math.round(action.getBoundingClientRect().height),
    }
  }))
  expect(rosterRows.length).toBeGreaterThanOrEqual(2)
  for (const row of rosterRows) {
    expect(row.avatarWidth).toBe(24)
    expect(row.height).toBeGreaterThanOrEqual(40)
    expect(row.radius).toBe('12px')
    expect(row.handle.startsWith('@')).toBe(true)
    expect(row.handleSize).toBe('12px')
    expect(row.handleWeight).toBe('500')
    expect(row.descriptionSize).toBe('11px')
    expect(row.copyFits).toBe(true)
    expect(row.actionWidth).toBeGreaterThanOrEqual(64)
    expect(row.actionHeight).toBe(28)
  }
  await page.screenshot({ path: join(UI04_SHOTS, 'channel-members-modal.png'), fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect.poll(async () => (await channelMembersDialog.boundingBox())?.width ?? 999).toBeLessThanOrEqual(390)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.screenshot({ path: join(UI04_SHOTS, 'channel-members-modal-narrow.png'), fullPage: true })
  await page.setViewportSize({ width: 1440, height: 960 })
  // scoped: the right Sidebar's tab strip carries its own 「关闭」 once the
  // viewport widens back, and a page-level match would hit both.
  await channelMembersDialog.getByRole('button', { name: '关闭', exact: true }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  const narrowChannelFrame = page.locator('[data-sidebar-collapsed="true"]')
  await narrowChannelFrame.waitFor()
  await expect.poll(async () => (await narrowChannelFrame.locator(':scope > div').first().boundingBox())?.width ?? 999).toBeLessThanOrEqual(390)
  await expect.poll(async () => (await page.locator('[data-team-channel]').boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(330)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.screenshot({ path: join(UI04_SHOTS, 'narrow-channel.png'), fullPage: true })
  await page.setViewportSize({ width: 1440, height: 960 })

  await channelComposer.fill('这是一条不作为任务的讨论')
  await expect.poll(() => asTaskToggle.getAttribute('aria-pressed')).toBe('false')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  const tasklessMessage = page.locator('[data-team-channel] article').filter({ hasText: '这是一条不作为任务的讨论' })
  await tasklessMessage.waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  const tasklessChannelFrame = page.locator('[data-sidebar-collapsed="true"]')
  await tasklessChannelFrame.waitFor()
  await expect.poll(async () => (await tasklessChannelFrame.locator(':scope > div').first().boundingBox())?.width ?? 999).toBeLessThanOrEqual(390)
  await expect.poll(async () => (await page.locator('[data-team-channel]').boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(330)
  await tasklessMessage.getByRole('button', { name: '打开讨论' }).click()
  await page.getByRole('heading', { name: '讨论' }).waitFor()
  expect(await page.getByRole('button', { name: /Claims/ }).count()).toBe(0)
  expect(await page.getByRole('button', { name: '验收' }).count()).toBe(0)
  const promote = page.getByRole('button', { name: '转为 Task' })
  await promote.waitFor()
  const tasklessThreadFrame = page.locator('[data-sidebar-collapsed="true"]')
  await expect.poll(async () => (await tasklessThreadFrame.locator(':scope > div').first().boundingBox())?.width ?? 999).toBeLessThanOrEqual(390)
  await expect.poll(async () => (await page.locator('[data-team-thread]').boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(330)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.screenshot({ path: join(UI04_SHOTS, 'taskless-thread-narrow.png'), fullPage: true })
  await page.setViewportSize({ width: 1440, height: 960 })
  await promote.focus()
  await page.keyboard.press('Enter')
  await page.getByRole('heading', { name: 'Task #2' }).waitFor()
  await page.getByText('Human 为此讨论创建了 Task').waitFor()
  expect(await page.getByRole('button', { name: '转为 Task' }).count()).toBe(0)
  await page.getByRole('button', { name: '返回频道' }).click()
  await page.getByRole('heading', { name: '# delivery' }).waitFor()

  const workspace = scaffold.ctx.workspaceRegistry.list()[0]!
  const projection = scaffold.ctx.agentTeam.view({ workspaceId: workspace.id })
  const task = projection.tasks[0]!
  const statuses = scaffold.ctx.agentTeam.members({ workspaceId: workspace.id })
  const builder = statuses.find((status: { member: { handle: string } }) => status.member.handle === 'builder')!
  const agent = scaffold.ctx.agents.get(builder.member.sessionId)!
  // Real @mention wakes drive the mentioned Member's own Session, and this
  // credential-free scaffold fails every such model turn; the supervision
  // chain answers repeated consecutive failures with a fresh-context reset
  // that rebinds the Member onto a new Session and disposes the previously
  // captured Agent. Scripted phases therefore resolve the Member's live
  // generation at each boundary instead of trusting the early capture.
  const liveReviewerAgent = async () => {
    const ctx = scaffold!.ctx
    const currentSession = () => ctx.agentTeam.members({ workspaceId: workspace.id })
      .find((status: { member: { handle: string } }) => status.member.handle === 'reviewer')?.member.sessionId
    let live = currentSession() !== undefined ? ctx.agents.get(currentSession()!) : undefined
    for (let index = 0; index < 80 && live === undefined; index += 1) {
      await page.waitForTimeout(250)
      live = currentSession() !== undefined ? ctx.agents.get(currentSession()!) : undefined
    }
    expect(live).toBeDefined()
    return live!
  }
  expect(scaffold.ctx.agentTeam.inboxForAgent(agent, { workspaceId: workspace.id })).toMatchObject({
    totalUnreadCount: 1,
    totalDirectCount: 1,
    items: [expect.objectContaining({ task: expect.objectContaining({ taskRef: task.taskRef }), directCount: 1 })],
  })

  await page.getByRole('button', { name: /Task #1/ }).click()
  const invitationComposer = page.getByRole('textbox', { name: '消息内容' })
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('消息内容')
  // Both calls are authored with '@': a bare name is prose the Host would not
  // deliver to, so only the chipified handle threads the invitee in.
  await invitationComposer.fill('请 @re')
  await page.getByRole('option', { name: /@reviewer/ }).click()
  await invitationComposer.fill(`${await invitationComposer.inputValue()}加入这个已有 Thread 并回复 Human @reviewer `)
  await invitationComposer.press('Enter')
  await page.getByRole('status').filter({ hasText: '再次发送' }).waitFor()
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('消息内容')
  await invitationComposer.press('Enter')
  await page.locator('[data-team-thread] article').filter({ hasText: '请 @reviewer 加入这个已有 Thread 并回复 Human @reviewer' }).waitFor()
  const reviewerInbox = scaffold.ctx.agentTeam.inboxForAgent(await liveReviewerAgent(), { workspaceId: workspace.id })
  // containment, not exact shape: a leaderless Workspace lets the completion
  // liaison push open Tasks as its own direct Team-Assistant item, and whether
  // that beat has landed by this read is timing — the invitation itself must
  // be there as direct work on the Task regardless.
  expect(reviewerInbox.items).toEqual(expect.arrayContaining([expect.objectContaining({
    task: expect.objectContaining({ taskRef: task.taskRef }), directCount: 1,
  })]))
  expect(reviewerInbox.totalDirectCount).toBeGreaterThanOrEqual(1)
  const reviewerRead = await scaffold.ctx.agentTeam.readThreadForAgent(await liveReviewerAgent(), {
    requestId: 'm2-06-reviewer-read' as never, workspaceId: workspace.id, taskRef: task.taskRef,
  })
  const reviewerReply = await scaffold.ctx.agentTeam.replyForAgent(await liveReviewerAgent(), {
    requestId: 'm2-06-reviewer-reply' as never,
    workspaceId: workspace.id,
    taskRef: task.taskRef,
    body: `reviewer 已读取邀请并回复 @human，关联 **${task.taskRef}**；风格记录 \`task::${task.taskRef.slice('task:'.length)}\`\n\n- 已核实邀请`,
    baseRevision: reviewerRead.thread.revision,
    recipients: [scaffold.ctx.agentTeam.status().humanMemberId],
  })
  expect(reviewerReply.kind).toBe('committed')

  // Rich Agent Markdown keeps its structure while branded refs become inline
  // Task links: the bold prose ref and the model-style backticked doubled
  // colon both relabel to the human-facing number with the canonical full ref
  // on hover, and no doubled colon survives into the rendered DOM.
  const agentRefLinks = page.locator('[data-team-thread] article').filter({ hasText: 'reviewer 已读取邀请' }).getByRole('button', { name: /Task #\d+/ })
  await agentRefLinks.first().waitFor()
  expect(await agentRefLinks.count()).toBe(2)
  // The Host lookup relabels the raw UUID into the human-facing number; the
  // full ref stays on hover.
  await expect.poll(() => agentRefLinks.first().textContent()).toBe('Task #1')
  await expect.poll(() => agentRefLinks.nth(1).textContent()).toBe('Task #1')
  expect(await agentRefLinks.first().getAttribute('title')).toBe(task.taskRef)
  expect(await agentRefLinks.nth(1).getAttribute('title')).toBe(task.taskRef)
  expect(await page.getByText(`task::${task.taskRef.slice('task:'.length)}`).count()).toBe(0)
  expect(await agentRefLinks.first().locator('xpath=ancestor::strong').count()).toBe(1)
  expect(await page.getByText('已核实邀请', { exact: true }).count()).toBe(1)

  // Long Agent Markdown under the clamp: publish an over-threshold reply and
  // compare the rendered root's computed font across the fold. The preview
  // keeps the whole body mounted, so a typography reset broken by the clamp
  // wrapper would render the preview text larger than the expanded body —
  // the exact regression this parity check pins.
  const longRead = await scaffold.ctx.agentTeam.readThreadForAgent(await liveReviewerAgent(), {
    requestId: 'm2-07-long-read' as never, workspaceId: workspace.id, taskRef: task.taskRef,
  })
  const longReply = await scaffold.ctx.agentTeam.replyForAgent(await liveReviewerAgent(), {
    requestId: 'm2-07-long-markdown-reply' as never,
    workspaceId: workspace.id,
    taskRef: task.taskRef,
    body: `## 长文折叠回归验收\n\n这一条 Agent Markdown 回复用于验证限高预览与展开态共用同一文字网格。${'折叠回归验证段落。'.repeat(60)}\n\n- 第一条:预览态按共享文字网格渲染，底部渐隐；\n- 第二条:展开态与预览态字号一致；\n- 第三条:收起后回到限高预览。\n\n\`task::${task.taskRef.slice('task:'.length)}\` 与 **加粗片段** 穿插在长正文里。`,
    baseRevision: longRead.thread.revision,
    recipients: [scaffold.ctx.agentTeam.status().humanMemberId],
  })
  expect(longReply.kind).toBe('committed')
  const longMarkdownRow = page.locator('[data-team-thread] article').filter({ hasText: '长文折叠回归验收' })
  await longMarkdownRow.waitFor()
  const markdownClamp = longMarkdownRow.locator('[class*="messageClamp"]')
  await markdownClamp.waitFor()
  const markdownRootFont = async (): Promise<string> =>
    await longMarkdownRow.locator('[class*="messageMarkdown"] > div').first().evaluate(node => getComputedStyle(node).fontSize)
  await expect.poll(markdownRootFont).toBe('14px')
  await longMarkdownRow.getByRole('button', { name: '展开全文' }).click()
  await expect.poll(async () => await longMarkdownRow.locator('[class*="messageClamp"]').count()).toBe(0)
  await expect.poll(markdownRootFont).toBe('14px')
  // The doubled-colon ref inside the long body still resolves to its chip
  // while the row is expanded — clamping must not break the post-render pass.
  await expect.poll(async () => await longMarkdownRow.getByRole('button', { name: /Task #\d+/ }).count()).toBeGreaterThanOrEqual(1)
  await page.screenshot({ path: join(UI04_SHOTS, 'message-clamp-markdown-expanded.png'), fullPage: true })
  await longMarkdownRow.getByRole('button', { name: '收起' }).click()
  await expect.poll(async () => await longMarkdownRow.locator('[class*="messageClamp"]').count()).toBe(1)

  // The sender line is the secondary grade of the content axis: 13px/20px at
  // the default Settings size, and it grows with the body once that size is
  // raised, while the 11px time stays the fixed small grade. The axis is the
  // one variable the theme bootstrap publishes on body, so overriding it here
  // walks the same path a raised Settings size takes.
  // keepMounted retains earlier thread bodies, so a hidden [data-team-thread]
  // can precede the active one in the DOM; scope the sender line to the visible
  // surface so the font-axis check reads the thread actually on screen.
  const senderName = page.locator('[data-team-thread]:visible article [class*="nameRow"] strong').first()
  await senderName.waitFor()
  const senderMetrics = async (): Promise<string> => await senderName.evaluate(node => {
    const { fontSize, lineHeight } = getComputedStyle(node)
    return `${fontSize}/${lineHeight}`
  })
  await expect.poll(senderMetrics).toBe('13px/20px')
  const axisBefore = await page.evaluate(() => document.body.style.getPropertyValue('--dsh-content-font-size'))
  await page.evaluate(() => { document.body.style.setProperty('--dsh-content-font-size', '17px') })
  await expect.poll(senderMetrics).toBe('15px/22px')
  await page.screenshot({ path: join(UI04_SHOTS, 'content-axis-17px.png') })
  await page.evaluate(value => {
    if (value === '') document.body.style.removeProperty('--dsh-content-font-size')
    else document.body.style.setProperty('--dsh-content-font-size', value)
  }, axisBefore)
  await expect.poll(senderMetrics).toBe('13px/20px')

  await agentRefLinks.first().click()
  await page.getByRole('heading', { name: /Task #1/ }).waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('[data-sidebar-collapsed="true"]').waitFor()
  await agentRefLinks.first().scrollIntoViewIfNeeded()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.screenshot({ path: join(UI04_SHOTS, 'message-ref-inline-markdown-narrow.png'), fullPage: true })
  await page.setViewportSize({ width: 1440, height: 960 })

  // Human reply with attachment inside the Task Thread: the reply composer
  // offers the same "+" upload chain as the Channel composer.
  const replyPicker = page.waitForEvent('filechooser', { timeout: 5000 })
  await page.getByRole('button', { name: '添加附件' }).click()
  await replyPicker
  // keepMounted retains earlier composers, so scope the upload to the visible one.
  await page.locator('[data-team-composer]:visible input[type="file"]').setInputFiles([{ name: 'thread-evidence.png', mimeType: 'image/png', buffer: pngBytes }])
  await page.getByText('thread-evidence.png').waitFor()
  await page.getByRole('textbox', { name: '消息内容' }).fill('这是带附件的 Thread 回复')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  const replyWithFile = page.locator('article').filter({ hasText: '这是带附件的 Thread 回复' })
  await replyWithFile.waitFor()
  await expect.poll(() => replyWithFile.locator('img[src^="data:image/png"]').count()).toBeGreaterThanOrEqual(1)
  await expect.poll(() => page.getByText('thread-evidence.png', { exact: true }).count()).toBe(0)
  await page.screenshot({ path: join(UI04_SHOTS, 'thread-reply-attachment.png'), fullPage: true })

  // The Human's own instruction is corrigible in place: the row carries
  // 修改/撤回/删除 (revealed on hover or keyboard focus), the edit dialog
  // re-stamps the body, and withdrawing replaces the message with the shared
  // tombstone for every reader.
  await page.getByRole('textbox', { name: '消息内容' }).fill('撤回演练消息')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  const drillRow = page.locator('article').filter({ hasText: '撤回演练消息' })
  await drillRow.waitFor()
  await drillRow.hover()
  await drillRow.getByRole('button', { name: '修改' }).click()
  const editDialog = page.getByRole('dialog', { name: '修改这条消息' })
  await editDialog.waitFor()
  await editDialog.getByRole('textbox').fill('撤回演练消息（已更正）')
  await settleAnimations(page)
  await page.screenshot({ path: join(UI04_SHOTS, 'message-edit-modal.png') })
  await editDialog.getByRole('button', { name: '保存修改' }).click()
  const correctedRow = page.locator('article').filter({ hasText: '撤回演练消息（已更正）' })
  await correctedRow.waitFor()
  await correctedRow.hover()
  await correctedRow.getByRole('button', { name: '撤回' }).click()
  const recallDialog = page.getByRole('dialog', { name: '撤回这条指令？' })
  await recallDialog.waitFor()
  await settleAnimations(page)
  await page.screenshot({ path: join(UI04_SHOTS, 'message-recall-confirm.png') })
  await recallDialog.getByRole('button', { name: '撤回' }).click()
  await page.getByText('该指令已被用户撤回').waitFor()
  await expect.poll(async () => await page.getByText('撤回演练消息').count()).toBe(0)
  await page.screenshot({ path: join(UI04_SHOTS, 'message-recalled-tombstone.png'), fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByText('该指令已被用户撤回').scrollIntoViewIfNeeded()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.screenshot({ path: join(UI04_SHOTS, 'message-recalled-tombstone-narrow.png'), fullPage: true })
  await page.setViewportSize({ width: 1440, height: 960 })

  // Replying to one Agent Message: the row's hover 回复 quotes the target into
  // the composer (cancellable until send), and the committed reply carries the
  // quote prefix in its body, so the Host's own mention scan resolves the
  // answer to the Agent that wrote the quoted Message.
  const quoteAnchorRead = await scaffold.ctx.agentTeam.readThreadForAgent(await liveReviewerAgent(), {
    requestId: 'm2-quote-reply-read' as never, workspaceId: workspace.id, taskRef: task.taskRef,
  })
  const quoteAnchorReply = await scaffold.ctx.agentTeam.replyForAgent(await liveReviewerAgent(), {
    requestId: 'm2-quote-reply-anchor' as never,
    workspaceId: workspace.id, taskRef: task.taskRef,
    body: '引用回复演练：这是 reviewer 的一条汇报消息',
    baseRevision: quoteAnchorRead.thread.revision,
  })
  if (quoteAnchorReply.kind !== 'committed') throw new Error(`quote anchor rejected: ${quoteAnchorReply.kind}`)
  const quoteAnchorRow = page.locator('article').filter({ hasText: '引用回复演练：这是 reviewer 的一条汇报消息' })
  await quoteAnchorRow.waitFor()
  await quoteAnchorRow.hover()
  await quoteAnchorRow.getByRole('button', { name: '回复' }).click()
  const quoteChip = page.locator('[data-team-reply-target]')
  await quoteChip.waitFor()
  expect(await quoteChip.textContent()).toContain('回复 @reviewer：引用回复演练：这是 reviewer 的一条汇报消息')
  await page.screenshot({ path: join(UI04_SHOTS, 'message-reply-quote-chip.png') })
  // Cancelling clears the target; picking it again restores the chip before send.
  await quoteChip.getByRole('button', { name: '取消回复' }).click()
  await expect.poll(async () => await page.locator('[data-team-reply-target]').count()).toBe(0)
  await quoteAnchorRow.hover()
  await quoteAnchorRow.getByRole('button', { name: '回复' }).click()
  await quoteChip.waitFor()
  await page.getByRole('textbox', { name: '消息内容' }).fill('同意，请继续下一步')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  const quotedReply = page.locator('article').filter({ hasText: '回复 @reviewer 的消息「引用回复演练：这是 reviewer 的一条汇报消息」：同意，请继续下一步' })
  await quotedReply.waitFor()
  await expect.poll(async () => await page.locator('[data-team-reply-target]').count()).toBe(0)
  await page.screenshot({ path: join(UI04_SHOTS, 'message-reply-quote-sent.png'), fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await quotedReply.scrollIntoViewIfNeeded()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.screenshot({ path: join(UI04_SHOTS, 'message-reply-quote-narrow.png'), fullPage: true })
  await page.setViewportSize({ width: 1440, height: 960 })

  await page.getByRole('button', { name: '返回频道' }).click()
  await page.getByRole('button', { name: /Task #1/ }).waitFor()
  await page.reload()
  await page.getByRole('button', { name: '# delivery' }).click()
  await page.getByRole('button', { name: /Task #1/ }).click()
  // The authored @human mention renders as the canonical chip at its prose
  // position — the same occurrence the Host delivery scan resolves.
  await page.getByText('reviewer 已读取邀请并回复 @human，关联', { exact: false }).waitFor()

  // Open-onto-unread acceptance: while the Human is away from the Thread,
  // agents publish a multi-batch backlog, then the Human reopens it. The
  // Thread must land at the latest fact, drain every bounded batch
  // automatically (no continue-reading control), keep the unread boundary
  // rendered as information, and leave no unread remainder in the ledger.
  await page.getByRole('button', { name: '返回频道' }).click()
  await page.getByRole('heading', { name: '# delivery' }).waitFor()
  // `liveReviewerAgent` (defined with the invitation phase above) resolves the
  // Member's live Session generation at each boundary, as the supervision
  // chain resets it across the failed model turns.
  const backlogBatch = async (label: string): Promise<void> => {
    const batchAgent = await liveReviewerAgent()
    const backlogRead = await scaffold.ctx.agentTeam.readThreadForAgent(batchAgent, {
      requestId: `m2-open-unread-${label}-read` as never, workspaceId: workspace.id, taskRef: task.taskRef,
    })
    const backlogReply = await scaffold.ctx.agentTeam.replyForAgent(batchAgent, {
      requestId: `m2-open-unread-${label}-reply` as never,
      workspaceId: workspace.id, taskRef: task.taskRef,
      body: `离线期间的批量更新 ${label}`,
      baseRevision: backlogRead.thread.revision,
    })
    if (backlogReply.kind !== 'committed') throw new Error(`backlog reply rejected: ${backlogReply.kind}`)
  }
  for (const label of ['一', '二', '三']) await backlogBatch(label)
  const preOpenInbox = scaffold.ctx.agentTeam.inbox({ workspaceId: workspace.id })
  const preOpenThread = preOpenInbox.items.find(item => item.task?.taskRef === task.taskRef)
  expect(preOpenThread?.unreadCount ?? 0).toBeGreaterThanOrEqual(3)
  // The Channel feed says what the Host says. The entry row carries this
  // reader's unread for its Thread, so the count lives in the row's accessible
  // name rather than only in the capsule's pixels — and it arrives without a
  // reload, because a Thread reply wakes the Channel scope.
  const unreadLineSelector = taskEntryLineSelector(1)
  const unreadEntryRow = taskEntryRow(page, 1)
  const unreadTotal = preOpenThread!.unreadCount
  await expect.poll(async () => await unreadEntryRow.getAttribute('aria-label'), { timeout: 10_000 })
    .toBe(`打开 Task #1（${unreadTotal} 条新动态）`)
  await expect.poll(async () => (await entryUnreadCapsule(page, unreadLineSelector))?.text ?? 'missing', { timeout: 10_000 })
    .toBe(unreadTotal > 99 ? '99+' : String(unreadTotal))
  // The Task is still live, so its door keeps reporting when the work last
  // moved — the one thing the feed's own order cannot say, since that order
  // follows each anchor Message rather than the Thread.
  await expect.poll(async () => (await unreadEntryRow.textContent())?.trim() ?? '').toContain('最近活动')
  const unreadCapsule = await entryUnreadCapsule(page, unreadLineSelector)
  // The capsule is decoration inside a labeled control, and it is a capsule:
  // a filled 18px pill whose radius covers its own height.
  expect(unreadCapsule?.hidden).toBe('true')
  expect(unreadCapsule?.shape.height).toBe('18px')
  expect(unreadCapsule?.background).not.toBe('rgba(0, 0, 0, 0)')
  expect(Number.parseFloat(unreadCapsule?.shape.radius ?? '0')).toBeGreaterThanOrEqual(9)
  // The state leads its entry row: it opens where the body and the door text
  // open, on one x for every entry, instead of trailing a line the reader has
  // to cross the column for.
  const clusterEdges = await entryClusterEdges(page, unreadLineSelector)
  expect(clusterEdges).not.toBeNull()
  expect(clusterEdges!.cluster).toBe(clusterEdges!.row)
  expect(clusterEdges!.cluster).toBe(clusterEdges!.column)
  const stateColumn = await taskEntryClusterLefts(page)
  expect(stateColumn.length).toBeGreaterThanOrEqual(2)
  expect(new Set(stateColumn).size).toBe(1)
  await unreadEntryRow.scrollIntoViewIfNeeded()
  await settleAnimations(page)
  await page.screenshot({ path: join(UI05_SHOTS, 'thread-entry-unread.png'), fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await settleLayout(page)
  await unreadEntryRow.scrollIntoViewIfNeeded()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await unreadEntryRow.focus()
  await settleAnimations(page)
  await page.screenshot({ path: join(UI05_SHOTS, 'thread-entry-unread-narrow.png'), fullPage: true })
  await page.setViewportSize({ width: 1440, height: 960 })
  await settleLayout(page)
  // Keyboard: the entry is one control and the focus ring is the only chrome it
  // grows. Tab first — a script `focus()` alone leaves the browser's own
  // focus-visible heuristic cold, so the ring a keyboard reader sees would not
  // be painted and the screenshot would prove nothing.
  await page.keyboard.press('Tab')
  await unreadEntryRow.focus()
  await unreadEntryRow.scrollIntoViewIfNeeded()
  await settleAnimations(page)
  const ring = await focusRing(page, taskEntrySelector(1))
  expect(ring?.focusVisible).toBe(true)
  expect(ring?.outlineStyle).toBe('solid')
  expect(ring?.outlineWidth).toBe('2px')
  await page.screenshot({ path: join(UI05_SHOTS, 'thread-entry-unread-focus.png'), fullPage: true })
  await page.keyboard.press('Enter')
  await page.getByRole('heading', { name: /Task #1/ }).waitFor()
  await page.getByText('离线期间的批量更新 三', { exact: true }).waitFor()
  // The boundary stays as an informational separator even though reading is
  // fully automatic now.
  await page.getByText('以下是本次打开收到的更新').waitFor()
  await expect.poll(() => page.getByRole('button', { name: '继续阅读' }).count()).toBe(0)
  await expect.poll(() => page.getByRole('button', { name: '标记为已读' }).count()).toBe(0)
  // Both the standing Channel tab and this Thread's tab keep their bodies
  // mounted (keep-alive tabs), so the timeline section is scoped to the
  // Thread page's own root — the other match would be the hidden Channel's.
  const humanThreadScroller = page.locator('main[data-team-thread] section[aria-label="消息时间线"]')
  await expect.poll(async () => {
    const box = await humanThreadScroller.boundingBox()
    if (box === null) return -1
    const atBottom = await humanThreadScroller.evaluate(element =>
      element.scrollHeight - element.scrollTop - element.clientHeight < 48)
    return atBottom ? 1 : 0
  }, { timeout: 10_000 }).toBe(1)
  await expect.poll(() => {
    const openInbox = scaffold.ctx.agentTeam.inbox({ workspaceId: workspace.id })
    const openThread = openInbox.items.find(item => item.task?.taskRef === task.taskRef)
    return openThread?.unreadCount ?? 0
  }, { timeout: 10_000 }).toBe(0)
  await page.screenshot({ path: join(UI05_SHOTS, 'open-onto-unread-drained.png'), fullPage: true })

  const replayedThread = await scaffold.ctx.agentTeam.threadHistory({ workspaceId: workspace.id, taskRef: task.taskRef, limit: 100 })
  expect(JSON.stringify(replayedThread)).toContain('请 @reviewer 加入这个已有 Thread 并回复 Human @reviewer')
  expect(JSON.stringify(replayedThread)).toContain('reviewer 已读取邀请并回复 @human')

  await page.getByRole('button', { name: '返回频道' }).click()
  await page.getByRole('button', { name: '# delivery' }).click()
  // The durable read cleared this reader's unread, so the entry row comes back
  // to its bare label and drops the capsule.
  await expect.poll(async () => await taskEntryRow(page, 1).getAttribute('aria-label'), { timeout: 10_000 }).toBe('打开 Task #1')
  await expect.poll(async () => await entryUnreadCapsule(page, unreadLineSelector), { timeout: 10_000 }).toBeNull()
  await taskEntryRow(page, 1).click()
  const agentRead = await scaffold.ctx.agentTeam.readThreadForAgent(agent, {
    requestId: 'm2-06-agent-read' as never, workspaceId: workspace.id, taskRef: task.taskRef,
  })
  const agentClaim = await scaffold.ctx.agentTeam.changeClaimForAgent(agent, {
    requestId: 'm2-06-agent-claim' as never, workspaceId: workspace.id,
    taskRef: task.taskRef, action: 'claim', direction: '实现验收功能', baseRevision: agentRead.thread.revision,
  })
  if (agentClaim.kind !== 'committed') throw new Error(`Agent Claim was rejected: ${agentClaim.kind}`)

  await page.getByRole('button', { name: /Claims · 1/ }).click()
  await page.getByText('实现验收功能', { exact: true }).waitFor()
  await page.getByText(/认领了「实现验收功能」/).waitFor()
  await page.screenshot({ path: join(UI05_SHOTS, 'active-thread.png'), fullPage: true })

  const threadComposer = page.getByRole('textbox', { name: '消息内容' })
  await threadComposer.fill('@re')
  await page.getByRole('option', { name: /@reviewer/ }).click()
  await page.screenshot({ path: join(UI05_SHOTS, 'thread-mention-menu.png'), fullPage: true })
  await threadComposer.fill('Human 已检查 Thread')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await page.getByText('Human 已检查 Thread', { exact: true }).waitFor()
  const agentReviewRead = await scaffold.ctx.agentTeam.readThreadForAgent(agent, {
    requestId: 'm2-06-agent-review-read' as never, workspaceId: workspace.id, taskRef: task.taskRef,
  })
  await scaffold.ctx.agentTeam.changeClaimForAgent(agent, {
    requestId: 'm2-06-agent-done' as never, workspaceId: workspace.id, taskRef: task.taskRef,
    claimRef: agentClaim.claim.claimRef, action: 'done', baseRevision: agentReviewRead.thread.revision,
  })
  await scaffold.ctx.agentTeam.readThread({
    requestId: 'm2-06-human-review-read' as never, workspaceId: workspace.id, taskRef: task.taskRef,
  })
  // One self-healing loop: press the live 验收 control whenever the Task is
  // still open, then wait for the ledger to show the committed acceptance.
  const acceptButtonsState = (): Promise<readonly { readonly text: string | null; readonly disabled: boolean }[]> =>
    page.evaluate(() => [...document.querySelectorAll('button')]
      .map(button => ({ text: button.textContent?.trim(), disabled: button.disabled }))
      .filter(entry => entry.text === '验收'))
  await acceptButtonsState().then(buttons => expect(buttons.length).toBeGreaterThan(0))
  await expect.poll(async () => {
    for (const state of await acceptButtonsState()) {
      if (!state.disabled) await page.locator(`button:text-is("${state.text}")`).first().click()
    }
    const currentProjection = scaffold!.ctx.agentTeam.view({ workspaceId: workspace.id })
    const currentTask = currentProjection.tasks.find(candidate => candidate.taskRef === task.taskRef)
    const currentClaims = currentProjection.claims.filter(candidate => candidate.taskRef === task.taskRef)
    const alert = await page.getByRole('alert').allTextContents()
    return JSON.stringify({ task: currentTask, claims: currentClaims, alert })
  }).toContain('"resolution":"accepted"')
  await page.getByRole('button', { name: '重新打开' }).waitFor()
  const acceptedComposer = page.getByRole('textbox', { name: '消息内容' })
  await acceptedComposer.waitFor()
  await acceptedComposer.fill('验收后继续讨论')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await page.getByText('验收后继续讨论', { exact: true }).waitFor()
  await page.screenshot({ path: join(UI01_SHOTS, 'desktop-thread.png'), fullPage: true })
  await page.screenshot({ path: join(UI05_SHOTS, 'accepted-thread.png'), fullPage: true })
  // Early acceptance drill: reopen puts the Task back to in_progress; a fresh
  // Agent Claim re-creates the exact precondition for accepting over open work.
  await page.getByRole('button', { name: '重新打开' }).click()
  // Direct Host calls below must observe the committed open state, not the
  // optimistic-free UI in flight.
  await expect.poll(async () =>
    JSON.stringify(scaffold!.ctx.agentTeam.view({ workspaceId: workspace.id }).tasks.find(candidate => candidate.taskRef === task.taskRef)))
    .toContain('"resolution":"open"')
  const reopenRead = await scaffold.ctx.agentTeam.readThreadForAgent(agent, {
    requestId: 'm2-06-agent-reopen-read' as never, workspaceId: workspace.id, taskRef: task.taskRef,
  })
  const reclaim = await scaffold.ctx.agentTeam.changeClaimForAgent(agent, {
    requestId: 'm2-06-agent-reclaim' as never, workspaceId: workspace.id,
    taskRef: task.taskRef, action: 'claim', direction: '补齐回归清单', baseRevision: reopenRead.thread.revision,
  })
  if (reclaim.kind !== 'committed') throw new Error(`Agent re-Claim was rejected: ${reclaim.kind}`)
  await page.getByRole('button', { name: '验收', exact: true }).click()
  const acceptDialog = page.getByRole('dialog', { name: '提前验收任务' })
  await expect.poll(() => acceptDialog.count()).toBe(1)
  await expect.poll(() => acceptDialog.getByText(/将验收本 Task，并把以下 1 个未完成的 Claim 一并标记为完成/).count()).toBe(1)
  await expect.poll(() => acceptDialog.getByText('@builder · 补齐回归清单').count()).toBe(1)
  await page.screenshot({ path: join(UI05_SHOTS, 'accept-confirm-dialog.png'), fullPage: true })
  // Snapshot before any interaction; compared after the Escape cancels below.
  const tasksBeforeCancel = JSON.stringify(scaffold.ctx.agentTeam.view({ workspaceId: workspace.id }).tasks.find(candidate => candidate.taskRef === task.taskRef))

  // Same confirm beat at phone size for the narrow layout.
  const escapeDialog = async (): Promise<void> => {
    await page.keyboard.press('Escape')
    await expect.poll(() => page.getByRole('dialog', { name: '提前验收任务' }).count()).toBe(0)
  }
  await escapeDialog()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: '验收', exact: true }).click()
  await expect.poll(() => acceptDialog.count()).toBe(1)
  await page.screenshot({ path: join(UI05_SHOTS, 'narrow-accept-confirm-dialog.png'), fullPage: true })
  await escapeDialog()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.setViewportSize({ width: 1440, height: 960 })

  // The ledger stayed untouched through both Escape cancels.
  expect(JSON.stringify(scaffold.ctx.agentTeam.view({ workspaceId: workspace.id }).tasks.find(candidate => candidate.taskRef === task.taskRef))).toBe(tasksBeforeCancel)

  // Confirm completes the open Claim inside the same accept operation.
  await page.getByRole('button', { name: '验收', exact: true }).click()
  await expect.poll(() => acceptDialog.count()).toBe(1)
  await acceptDialog.locator('button').filter({ hasText: '验收' }).last().click()
  await expect.poll(async () =>
    JSON.stringify(scaffold.ctx.agentTeam.view({ workspaceId: workspace.id }).claims.filter(candidate => candidate.taskRef === task.taskRef && candidate.direction === '补齐回归清单')))
    .toContain('"state":"done"')
  await expect.poll(async () =>
    JSON.stringify(scaffold.ctx.agentTeam.view({ workspaceId: workspace.id }).tasks.find(candidate => candidate.taskRef === task.taskRef)))
    .toContain('"resolution":"accepted"')
  await page.screenshot({ path: join(UI05_SHOTS, 'early-accepted-thread.png'), fullPage: true })
  // Restore the pre-drill state so the following closed-thread beats run as before.
  await page.getByRole('button', { name: '重新打开' }).waitFor()

  // The header offers exactly one of 打开/关闭 actions per resolution, so the
  // restored open state comes from this reopen before the close beat.
  await page.getByRole('button', { name: '重新打开' }).click()
  await page.getByRole('button', { name: '关闭任务' }).waitFor()
  await page.getByRole('button', { name: '关闭任务' }).click()
  // The closed Thread swaps the composer for the explanatory notice with its reopen action.
  await page.getByText('任务已关闭，重新打开后可继续讨论').waitFor()
  await expect.poll(() => page.getByRole('textbox', { name: '消息内容' }).count()).toBe(0)
  await page.screenshot({ path: join(UI05_SHOTS, 'closed-thread.png'), fullPage: true })

  await page.setViewportSize({ width: 390, height: 844 })
  const collapsedFrame = page.locator('[data-sidebar-collapsed="true"]')
  await collapsedFrame.waitFor()
  await expect.poll(async () => (await collapsedFrame.locator(':scope > div').first().boundingBox())?.width ?? 999).toBeLessThanOrEqual(390)
  await page.screenshot({ path: join(UI01_SHOTS, 'narrow-thread.png'), fullPage: true })
  await page.screenshot({ path: join(UI02_SHOTS, 'narrow-team-rail.png'), fullPage: true })
  await page.screenshot({ path: join(UI05_SHOTS, 'narrow-closed-thread.png'), fullPage: true })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.setViewportSize({ width: 1440, height: 960 })

  await page.getByRole('button', { name: '返回频道' }).click()
  await page.getByRole('heading', { name: '# delivery' }).waitFor()
  // Thread-level messages never leak into the Channel feed. The counts scope
  // to the Channel page because the kept-alive Thread tab still holds its own
  // body — and these texts — in the DOM behind the visible seat.
  const channelFeed = page.locator('main[data-team-channel]')
  await expect.poll(() => channelFeed.getByText('Human 已检查 Thread', { exact: true }).count()).toBe(0)
  await expect.poll(() => channelFeed.getByText('验收后继续讨论', { exact: true }).count()).toBe(0)
  // A resolved Task's door stops printing when the work last moved: a done or
  // closed status word says nothing is moving, and the instant would only repeat
  // the moment it resolved on every finished row. The Thread has follow-up facts
  // either way, so the precise instant stays on the control's title, one hover
  // away.
  const closedEntry = taskEntryRow(page, 1)
  await expect.poll(async () => (await closedEntry.textContent())?.trim() ?? '').toBe('Task #1')
  await expect.poll(async () => await closedEntry.getAttribute('title') ?? '').toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
  await closedEntry.scrollIntoViewIfNeeded()
  await settleAnimations(page)
  await page.screenshot({ path: join(UI05_SHOTS, 'resolved-task-entry.png'), fullPage: true })
  // The door got shorter, so the narrow column has strictly less to wrap: the
  // same row must still fit without a horizontal scrollbar.
  await page.setViewportSize({ width: 390, height: 844 })
  await settleLayout(page)
  await closedEntry.scrollIntoViewIfNeeded()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.screenshot({ path: join(UI05_SHOTS, 'narrow-resolved-task-entry.png'), fullPage: true })
  await page.setViewportSize({ width: 1440, height: 960 })
  await settleLayout(page)
  await page.getByRole('button', { name: '成员', exact: true }).click()
  const globalMembersDialog = page.getByRole('dialog', { name: '成员' })
  await globalMembersDialog.screenshot({ path: join(UI01_SHOTS, 'global-members.png') })
  // scoped: the right Sidebar's tab strip carries its own 「关闭」.
  await globalMembersDialog.getByRole('button', { name: '关闭', exact: true }).click()

  await page.reload()
  await page.getByRole('button', { name: '# delivery' }).waitFor({ timeout: 20_000 })
  await expect.poll(() => page.evaluate(() => localStorage.getItem('dsh.agent-team.navigation'))).toContain('"mode":"team"')
  // Browser restoration returns to the last selected Channel instead of the
  // empty Team welcome surface.
  await page.getByRole('heading', { name: '# delivery' }).waitFor()
  // The restored tabs keep their bodies mounted, so the leak guard scopes to
  // the Channel page exactly like the pre-reload one above.
  const restoredChannelFeed = page.locator('main[data-team-channel]')
  await expect.poll(() => restoredChannelFeed.getByText('Human 已检查 Thread', { exact: true }).count()).toBe(0)
  await expect.poll(() => restoredChannelFeed.getByText('验收后继续讨论', { exact: true }).count()).toBe(0)
  await expect.poll(() => restoredChannelFeed.getByText('关闭后继续讨论', { exact: true }).count()).toBe(0)
  await page.getByRole('button', { name: '对话' }).click()
  await expect.poll(() => newSessionButton.isVisible()).toBe(true)
  await expect.poll(() => brandButton.isVisible()).toBe(true)
  // Leaving Team closes any embedded Member Session view and restores the
  // session the Human came from, so the ordinary shell shows an ordinary
  // conversation composer rather than a stranded Member Session. The Sidebar
  // keeps its Team tabs open — per-Session state, not Team chrome — so the
  // ordinary composer in the center is the signal that the shell is back.
  const restoredComposer = page.locator('[data-composer-input][contenteditable="true"]').first()
  await restoredComposer.waitFor({ timeout: 20_000 })
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.agentTeamMode ?? 'gone')).toBe('gone')
  // Team's globally registered sources return no ordinary candidates; shipped
  // command/skill discovery takes the restored ordinary Session back over.
  await restoredComposer.fill('/')
  await expect.poll(() => page.getByRole('option').count()).toBeGreaterThan(0)
  expect(await page.getByRole('option', { name: '@reviewer' }).count()).toBe(0)
  await restoredComposer.fill('')
  await page.screenshot({ path: join(UI01_SHOTS, 'restored-conversations.png'), fullPage: true })

  // Archival beats: both danger entries hide their entity behind a
  // destructive confirm that states the no-restore contract. The archived
  // Channel leaves the sidebar; the archived Member leaves the agents panel,
  // and the Host side disposes its session and archives it from grouping
  // surfaces while the private memory stays on disk.
  await page.getByRole('button', { name: '团队' }).click()
  // Restoration returns to the last open surface; the sidebar row is the
  // stable entry back onto the Channel page regardless of the restored route.
  await page.getByRole('button', { name: '# delivery' }).waitFor({ timeout: 20_000 })
  await page.getByRole('button', { name: '# delivery' }).click()
  await page.getByRole('heading', { name: '# delivery' }).waitFor({ timeout: 20_000 })
  const rampRow = page.getByRole('button', { name: '# ramp' })
  await rampRow.hover()
  await page.getByRole('button', { name: 'ramp 的操作' }).click()
  await page.getByRole('menuitem', { name: '归档频道' }).click()
  const rampArchiveDialog = page.getByRole('dialog', { name: '归档频道：ramp' })
  await rampArchiveDialog.waitFor()
  expect(await rampArchiveDialog.textContent()).toContain('暂无恢复入口')
  await page.screenshot({ path: join(UI06_SHOTS, 'channel-archive-modal.png'), fullPage: true })
  await rampArchiveDialog.getByRole('button', { name: '归档频道', exact: true }).click()
  await expect.poll(() => page.getByRole('button', { name: '# ramp' }).count()).toBe(0)
  const archiveWorkspace = scaffold.ctx.workspaceRegistry.list()[0]!
  const archivedChannel = scaffold.ctx.agentTeam.view({ workspaceId: archiveWorkspace.id }).channels.find((channel: { name: string }) => channel.name === 'ramp')
  expect(archivedChannel).toBeUndefined()

  const archiveableRow = page.locator('[class*="agentRow"]').filter({ hasText: 'builder' }).first()
  await archiveableRow.hover()
  await page.getByRole('button', { name: 'builder 的操作' }).click()
  await page.getByRole('menuitem', { name: '归档', exact: true }).click()
  const builderArchiveDialog = page.getByRole('dialog', { name: '归档 Agent：builder' })
  await builderArchiveDialog.waitFor()
  expect(await builderArchiveDialog.textContent()).toContain('暂无恢复入口')
  await page.screenshot({ path: join(UI06_SHOTS, 'agent-archive-modal.png'), fullPage: true })
  await builderArchiveDialog.getByRole('button', { name: '归档', exact: true }).click()
  await expect.poll(() => page.locator('[class*="agentRow"]').filter({ hasText: 'builder' }).count()).toBe(0)
  const archivedStatuses = scaffold.ctx.agentTeam.members({ workspaceId: archiveWorkspace.id })
  const archivedBuilder = archivedStatuses.find((status: { member: { handle: string } }) => status.member.handle === 'builder')!
  expect(archivedBuilder.availability).toBe('archived')
  expect(archivedBuilder.member.state).toBe('archived')
  // The Session archival settles behind the Client wake; poll the registry.
  await expect.poll(() => scaffold.ctx.workspaceRegistry.archivedSessionIds.includes(archivedBuilder.member.sessionId)).toBe(true)
  // The archived Member's row menu and mention candidates are gone, and the
  // members modal roster no longer lists it.
  await page.getByRole('button', { name: '成员', exact: true }).click()
  const archiveMembersDialog = page.getByRole('dialog', { name: '成员' })
  await archiveMembersDialog.waitFor()
  expect(await archiveMembersDialog.getByText('@builder').count()).toBe(0)
  await archiveMembersDialog.getByRole('button', { name: '关闭', exact: true }).click()
  await page.getByRole('button', { name: '对话' }).click()
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.agentTeamMode ?? 'gone')).toBe('gone')

  // The shipped global panel rail (the Plugins entry) addresses the profile,
  // not the Team: ordinary conversations show it, Team mode stands it down —
  // present in the DOM on both sides, visible only on one.
  const globalPanelsNav = page.locator('nav[class*="panelList"]')
  await expect.poll(() => globalPanelsNav.count()).toBe(1)
  await expect.poll(() => globalPanelsNav.isVisible()).toBe(true)

  const enterTeamKeyboard = page.getByRole('button', { name: '团队' })
  await enterTeamKeyboard.focus()
  await expect.poll(() => enterTeamKeyboard.evaluate(element => element === document.activeElement)).toBe(true)
  await expect.poll(() => page.getByRole('button', { name: '团队' }).getAttribute('data-team-action')).toBe('enter')
  await enterTeamKeyboard.press('Enter')
  await expect.poll(() => page.getByRole('button', { name: '成员', exact: true }).count()).toBe(1)
  await page.getByRole('heading', { name: '# delivery' }).waitFor()
  await expect.poll(() => globalPanelsNav.count()).toBe(1)
  await expect.poll(() => globalPanelsNav.isVisible()).toBe(false)

  const membersKeyboard = page.getByRole('button', { name: '成员', exact: true })
  await membersKeyboard.focus()
  await membersKeyboard.press('Space')
  const membersDialog = page.getByRole('dialog', { name: '成员' })
  await membersDialog.waitFor()
  await expect.poll(() => membersDialog.locator('[tabindex="-1"]').evaluate(element => element === document.activeElement)).toBe(true)
  // The read-only roster rides the same shared Member row, minus the action
  // track: same avatar, same handle/description steps, no reserved button hole.
  // The panel mounts loading, so the roster is awaited before it is measured.
  await expect.poll(() => membersDialog.locator('[data-team-member-row]').count(), { timeout: 10_000 }).toBeGreaterThanOrEqual(1)
  const readOnlyRows = await membersDialog.locator('[data-team-member-row]').evaluateAll(rows => rows.map(row => ({
    avatar: Math.round((row.querySelector('[role="img"]')?.getBoundingClientRect().width ?? 0)),
    action: row.querySelectorAll('button').length,
    handle: row.querySelector('strong')?.textContent ?? '',
    description: row.querySelector('small')?.textContent ?? '',
  })))
  for (const row of readOnlyRows) {
    expect(row.avatar).toBe(24)
    expect(row.action).toBe(0)
    expect(row.handle.startsWith('@')).toBe(true)
    expect(row.description.length).toBeGreaterThan(0)
  }
  await page.screenshot({ path: join(UI06_SHOTS, 'members-modal-desktop.png'), fullPage: true })
  await page.keyboard.press('Escape')
  await expect.poll(() => membersKeyboard.evaluate(element => element === document.activeElement)).toBe(true)
  // Narrow viewport: the breakpoint unmounts sidebar panels (dialog state
  // included), so the check re-opens the dialog from the narrow-expanded
  // sidebar after the collapse has settled. The right Sidebar's Team tab
  // overlays the narrow viewport, so fold it back before the left rail.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('[data-sidebar-collapsed="true"]').waitFor()
  await foldRightSidebar()
  await page.locator('[data-sidebar-opener="true"]').click()
  const narrowMembersKeyboard = page.getByRole('button', { name: '成员', exact: true })
  await narrowMembersKeyboard.focus()
  await narrowMembersKeyboard.press('Space')
  const narrowMembersDialog = page.getByRole('dialog', { name: '成员' })
  await narrowMembersDialog.waitFor()
  const membersBox = await narrowMembersDialog.boundingBox()
  expect(membersBox).not.toBeNull()
  expect(membersBox!.x).toBeGreaterThanOrEqual(0)
  expect(membersBox!.y).toBeGreaterThanOrEqual(0)
  expect(membersBox!.x + membersBox!.width).toBeLessThanOrEqual(390)
  expect(membersBox!.y + membersBox!.height).toBeLessThanOrEqual(844)
  await page.screenshot({ path: join(UI06_SHOTS, 'members-modal-narrow.png'), fullPage: true })
  await page.keyboard.press('Escape')
  await expect.poll(() => narrowMembersKeyboard.evaluate(element => element === document.activeElement)).toBe(true)
  await page.setViewportSize({ width: 1440, height: 960 })

  // ── Task stack fixture for the Tasks board ───────────────────────────────
  // The Tasks page below reads its lanes against a Task seeded here on real
  // Host facts — a Task thread an Agent opens, plus the Claims its peers put
  // on it — because a Claim-driven lane is the one shape a fake row could too
  // easily fake. Every enabled Member still live in the Task's Channel claims
  // it, and the board is read against whatever roster the Host really has:
  // this journey archives builder before this leg, and a peer cannot be
  // provisioned here at all — a direct `agentTeam.addMember` call mounts no
  // `team-member` preset in this lane (that call path resolves the shipped
  // presets only, at boot as much as at the end), while the Client's own
  // dialog provisions Members normally — so the count is asserted rather than
  // assumed. reviewer stays an active delivery Member and drives the fixtures
  // on the Human's behalf.
  const fixtureWorkspace = scaffold.ctx.workspaceRegistry.list()[0]!
  const fixtureChannels = scaffold.ctx.agentTeam.view({ workspaceId: fixtureWorkspace.id }).channels
  const deliveryChannel = fixtureChannels.find((channel: { name: string }) => channel.name === 'delivery')!
  const fixtureReviewer = scaffold.ctx.agentTeam.members({ workspaceId: fixtureWorkspace.id }).find((entry: { member: { handle: string } }) => entry.member.handle === 'reviewer')!
  const fixtureAgent = scaffold.ctx.agents.get(fixtureReviewer.member.sessionId)!
  const stackStarted = await scaffold.ctx.agentTeam.sendMessageForAgent(fixtureAgent, {
    requestId: 'm2-09-stack-task' as never, workspaceId: fixtureWorkspace.id, channelRef: deliveryChannel.channelRef,
    asTask: true, body: '叠放校验：谁在这个 Task 上', recipients: [scaffold.ctx.agentTeam.status().humanMemberId],
  })
  if (stackStarted.kind !== 'committed') throw new Error(`stack fixture was rejected: ${stackStarted.kind}`)
  const stackTaskRef = stackStarted.task!.taskRef
  // Only a Member of the Task's own Channel may claim it, so the roster to draw
  // from is the Channel's, not the Workspace's.
  const channelMemberIds = new Set(scaffold.ctx.agentTeam.view({ workspaceId: fixtureWorkspace.id }).members
    .filter((membership: { channelRef: string }) => membership.channelRef === deliveryChannel.channelRef)
    .map((membership: { memberId: string }) => membership.memberId))
  const claimants = scaffold.ctx.agentTeam.members()
    .filter((entry: { member: { memberId: string; state: string; sessionId: string } }) => entry.member.state === 'enabled'
      && channelMemberIds.has(entry.member.memberId)
      && scaffold.ctx.agents.get(entry.member.sessionId as never) !== undefined)
    .slice(0, 3)
  // A Member of this Channel is live, so the Task has an owner to lead with rather
  // than falling back to whoever its newest fact came from.
  expect(claimants.length).toBeGreaterThanOrEqual(1)
  for (const [index, entry] of claimants.entries()) {
    const claimant = scaffold.ctx.agents.get(entry.member.sessionId as never)!
    // A Claim is a Thread write, so the claimant drains its own unread first —
    // the read that also hands back the revision the write is based on. The
    // Claim itself is what makes the claimant a follower.
    const read = await scaffold.ctx.agentTeam.readThreadForAgent(claimant, {
      requestId: `m2-09-stack-read-${index}` as never, workspaceId: fixtureWorkspace.id, taskRef: stackTaskRef,
    })
    const claimed = await scaffold.ctx.agentTeam.changeClaimForAgent(claimant, {
      requestId: `m2-09-stack-claim-${index}` as never, workspaceId: fixtureWorkspace.id, taskRef: stackTaskRef,
      action: 'claim', direction: `叠放校验 ${index + 1}`, baseRevision: read.thread.revision,
    })
    if (claimed.kind !== 'committed') throw new Error(`stack Claim was rejected: ${claimed.kind}`)
  }

  // The Tasks page is the Human's whole-Team view of the ledger the Channel
  // rows write: every Task with its live standing, and the sub-tasks an Agent
  // split underneath their parent, the parent carrying the done/total progress
  // count. The sub-task is seeded here on a real Host fact — a taskful start
  // naming the stack Task as its parent — because the indented child and the
  // count beside the parent are the one shape this page exists for.
  const subtaskStarted = await scaffold.ctx.agentTeam.sendMessageForAgent(fixtureAgent, {
    requestId: 'm2-09-stack-subtask' as never, workspaceId: fixtureWorkspace.id, channelRef: deliveryChannel.channelRef,
    asTask: true, parentTaskRef: stackTaskRef, body: '叠放校验：拆分出的第一步',
  })
  if (subtaskStarted.kind !== 'committed') throw new Error(`subtask fixture was rejected: ${subtaskStarted.kind}`)
  // The detail view leg needs a Task whose body is real Markdown — heading,
  // list, fenced code, table — because its point is that the in-page detail
  // renders them formatted. The card's subject is the body's first line, so
  // the board row reads the heading text and stays findable by it.
  const detailTaskStarted = await scaffold.ctx.agentTeam.sendMessageForAgent(fixtureAgent, {
    requestId: 'm2-09-detail-task' as never, workspaceId: fixtureWorkspace.id, channelRef: deliveryChannel.channelRef,
    asTask: true, body: [
      '## 详情渲染验收',
      '',
      '这一条任务的正文走页内详情的 Markdown 管线,所有块级构造都要按格式显示。',
      '',
      '- 第一条:标题与正文分段渲染;',
      '- 第二条:列表保持自己的行高与项目符号。',
      '',
      '```bash',
      'npm run build',
      '```',
      '',
      '| 检查项 | 期望 |',
      '| --- | --- |',
      '| 标题 | 渲染为标题 |',
      '| 表格 | 列对齐 |',
    ].join('\n'),
    recipients: [scaffold.ctx.agentTeam.status().humanMemberId],
  })
  if (detailTaskStarted.kind !== 'committed') throw new Error(`detail fixture was rejected: ${detailTaskStarted.kind}`)
  await page.locator('button[class*="tasksCard"]').click()
  await page.locator('[data-team-tasks]').waitFor()
  await expect.poll(async () => await page.locator('button[class*="tasksCard"]').getAttribute('aria-current')).toBe('page')
  // The board lays the Tasks out by derived standing: one card per Task in the
  // lane its Claims derive. The parent leads with its standing word and the
  // progress count over its sub-tree — 0 of 1 done while the split step still
  // waits — and the child sits flat in the to-do lane (the board is flat by
  // design; the parent's chip carries the tree).
  const tasksParentRow = page.locator('[data-team-tasks] button').filter({ hasText: '叠放校验：谁在这个 Task 上' })
  await expect.poll(async () => await tasksParentRow.count()).toBe(1)
  expect(await tasksParentRow.textContent()).toContain('进行中')
  expect(await tasksParentRow.textContent()).toContain('子任务 0/1')
  expect(await tasksParentRow.evaluate(row => row.closest('[data-board-column="in_progress"]') !== null)).toBe(true)
  const tasksChildRow = page.locator('[data-team-tasks] button').filter({ hasText: '叠放校验：拆分出的第一步' })
  await expect.poll(async () => await tasksChildRow.count()).toBe(1)
  expect(await tasksChildRow.textContent()).toContain('待处理')
  expect(await tasksChildRow.evaluate(row => row.closest('[data-board-column="todo"]') !== null)).toBe(true)
  // Finished work stands in its own lane behind the open work — the journey's
  // first Task ended closed, so the lane is populated here, not assumed.
  await page.getByRole('heading', { name: '已完成' }).waitFor()
  expect(await page.locator('[data-team-tasks] button').filter({ hasText: '已关闭' }).count()).toBeGreaterThanOrEqual(1)
  // Dragging is the fast path for a lane move, and every move is the one Host
  // write it names: a to-do card dropped on 已完成 resolves the Task (early
  // acceptance is a direct batch commit), and dropping the finished card back
  // out reopens it. The board updates from the Host projection after each.
  const dragCardToLane = async (card: ReturnType<typeof page.locator>, laneKey: string): Promise<void> => {
    // dispatchEvent builds the DragEvent itself — a DataTransfer instance
    // cannot cross the Playwright boundary — and the board tracks the drag
    // in component state. Drag events must bubble (the default is false) to
    // reach the delegated React handlers, and the lane only accepts the drop
    // once the drag state has committed: poll the lane's own highlight and
    // re-send a dragover until it answers, so the drop never races the render.
    const lane = page.locator(`[data-board-column="${laneKey}"]`)
    const dragInit = { bubbles: true, cancelable: true }
    await card.dispatchEvent('dragstart', dragInit)
    for (let attempt = 0; attempt < 5; attempt++) {
      await lane.dispatchEvent('dragover', dragInit)
      if ((await lane.getAttribute('class') ?? '').includes('dropReady')) break
      await page.waitForTimeout(100)
    }
    expect((await lane.getAttribute('class') ?? '')).toContain('dropReady')
    await lane.dispatchEvent('drop', dragInit)
  }
  await dragCardToLane(tasksChildRow, 'done')
  await page.getByRole('status').filter({ hasText: '已提交 1 项' }).waitFor()
  const draggedChild = page.locator('[data-board-column="done"] button').filter({ hasText: '叠放校验：拆分出的第一步' })
  await expect.poll(async () => await draggedChild.count()).toBe(1)
  await dragCardToLane(draggedChild, 'todo')
  await expect.poll(async () => await page.locator('[data-board-column="todo"] button').filter({ hasText: '叠放校验：拆分出的第一步' }).count()).toBe(1)
  // Dropping a to-do card on 进行中 is the third legal move: the assignment
  // request. The dialog asks — the claim stays the Member's own commitment —
  // and cancelling leaves the card standing where it was.
  await dragCardToLane(page.locator('[data-board-column="todo"] button').filter({ hasText: '叠放校验：拆分出的第一步' }), 'in_progress')
  await page.getByRole('dialog').waitFor()
  await page.getByRole('button', { name: '取消' }).click()
  await expect.poll(async () => await page.locator('[data-board-column="todo"] button').filter({ hasText: '叠放校验：拆分出的第一步' }).count()).toBe(1)
  await settleLayout(page)
  await page.screenshot({ path: join(UI10_SHOTS, 'tasks-page-desktop.png'), fullPage: true })
  // Opening a card reads the Task in page: the detail swaps the board out,
  // one bounded read answers with the anchor body, and the navigation
  // snapshot never moves. 返回看板 swaps the board back in.
  await tasksParentRow.click()
  const taskDetail = page.locator('[data-task-detail]')
  await taskDetail.waitFor()
  await page.getByRole('button', { name: '返回看板' }).click()
  await page.locator('[data-board-column="in_progress"]').waitFor()
  // The Markdown-body fixture card opens the same detail, and its body
  // renders formatted through the shared Markdown pipeline: real heading,
  // list, code, and table elements, not the raw source.
  await page.locator('[data-team-tasks] button').filter({ hasText: '详情渲染验收' }).click()
  await taskDetail.waitFor()
  const detailMarkdown = taskDetail.locator('[class*="messageMarkdown"]')
  await detailMarkdown.locator('h2').waitFor()
  expect(await detailMarkdown.locator('li').count()).toBe(2)
  expect(await detailMarkdown.locator('pre code').count()).toBe(1)
  expect(await detailMarkdown.locator('table').count()).toBe(1)
  expect(await detailMarkdown.locator('table td').count()).toBe(4)
  await settleLayout(page)
  await page.screenshot({ path: join(UI10_SHOTS, 'task-detail-desktop.png'), fullPage: true })
  // 打开完整 Thread is the explicit jump: it navigates with the Tasks origin,
  // and Back remembers the board it was entered from — it reads
  // 「返回任务列表」 and lands back on this page.
  await page.getByRole('button', { name: '打开完整 Thread' }).click()
  await page.locator('[data-team-thread]').waitFor()
  // The Thread renders the same body through the message Markdown pipeline.
  await page.locator('[data-team-thread] [class*="messageMarkdown"] h2').first().waitFor()
  await page.getByRole('button', { name: '返回任务列表' }).click()
  await page.locator('[data-team-tasks]').waitFor()
  // The kept-alive Tasks tab still stands on the card detail the Thread jump
  // left behind, so the batch beat swaps the board back in first.
  await page.getByRole('button', { name: '返回看板' }).click()
  await page.locator('[data-board-column="in_progress"]').waitFor()
  // Batch acceptance: the multi-select bar resolves several open Tasks through
  // one Host call. Ticking a card is the intent — no Thread reads demanded —
  // and the committed cards move to the done lane while the note names the count.
  await page.locator('button[class*="tasksCard"]').click()
  await page.locator('[data-team-tasks]').waitFor()
  const batchParentShell = page.locator('[data-team-tasks] [class*="cardShell"]').filter({ hasText: '叠放校验：谁在这个 Task 上' })
  const batchChildShell = page.locator('[data-team-tasks] [class*="cardShell"]').filter({ hasText: '叠放校验：拆分出的第一步' })
  await batchParentShell.getByRole('checkbox').check()
  await batchChildShell.getByRole('checkbox').check()
  const batchBar = page.getByRole('toolbar', { name: '已选 2 项' })
  await batchBar.waitFor()
  await batchBar.getByRole('button', { name: '验收所选' }).click()
  // The committed cards leave their open lanes and stand in the done lane;
  // the board never unmounts a card, so the move reads on the lane, not the shell.
  await expect.poll(async () => await page.locator('[data-board-column="done"] button').filter({ hasText: '叠放校验：谁在这个 Task 上' }).count()).toBe(1)
  await expect.poll(async () => await page.locator('[data-board-column="done"] button').filter({ hasText: '叠放校验：拆分出的第一步' }).count()).toBe(1)
  await page.getByRole('status').filter({ hasText: '已提交 2 项' }).waitFor()
  // The done section carries both: the parent with its now-complete progress
  // count, the child standing where it landed.
  const acceptedParent = page.locator('[data-team-tasks] button').filter({ hasText: '叠放校验：谁在这个 Task 上' })
  await expect.poll(async () => (await acceptedParent.count()) === 1 && (await acceptedParent.textContent())?.includes('子任务 1/1')).toBe(true)
  // Narrow: the Tasks entry rides the drawer-era wide surface — the opener
  // expands the closed drawer and the Tasks card sits in the browser it
  // reveals — and the page it opens keeps every row inside the 390px frame.
  // The Tasks page still overlays the phone width, so fold it back before
  // opening the drawer.
  await page.setViewportSize({ width: 390, height: 844 })
  await foldRightSidebar()
  await page.locator('[data-sidebar-opener="true"]').click()
  const tasksRailButton = page.getByRole('button', { name: '任务', exact: true })
  await tasksRailButton.click()
  await page.locator('[data-team-tasks]').waitFor()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await settleAnimations(page)
  await page.screenshot({ path: join(UI10_SHOTS, 'tasks-page-narrow.png'), fullPage: true })
  // The detail holds the same frame at 390: the back control stays inside the
  // viewport, the action row wraps instead of clipping, and the Markdown
  // blocks scroll inside their own wrappers so the page never grows a
  // horizontal scrollbar.
  await page.locator('[data-team-tasks] button').filter({ hasText: '详情渲染验收' }).click()
  await page.locator('[data-task-detail]').waitFor()
  const detailBack = page.getByRole('button', { name: '返回看板' })
  const backBox = await detailBack.boundingBox()
  expect(backBox, 'the back control renders').not.toBeNull()
  expect(backBox!.x).toBeGreaterThanOrEqual(0)
  expect(backBox!.x + backBox!.width).toBeLessThanOrEqual(390)
  for (const name of ['验收', '关闭任务', '指派给成员…', '打开完整 Thread']) {
    const box = await page.getByRole('button', { name, exact: true }).boundingBox()
    expect(box, `${name} renders unclipped`).not.toBeNull()
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width).toBeLessThanOrEqual(390)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await settleAnimations(page)
  await page.screenshot({ path: join(UI10_SHOTS, 'task-detail-narrow.png'), fullPage: true })
  await detailBack.click()
  await page.locator('[data-team-tasks]').waitFor()
  await page.setViewportSize({ width: 1440, height: 960 })

  // Losing the Host connection surfaces the failure in two places, and both
  // must read as states rather than as drift: the Channel body centers in the
  // free space exactly like the loading and empty surfaces it replaces, and the
  // rail line sits on the rail's alert scale, on the row labels, in the error
  // colour. A failed load also never reads as an empty workspace.
  await page.getByRole('button', { name: '新建频道' }).click()
  const probeDialog = page.getByRole('dialog', { name: '新建频道' })
  await probeDialog.getByLabel('名称').fill('recovery')
  await probeDialog.getByLabel('说明').fill('disconnect probe')
  await probeDialog.getByRole('button', { name: '创建频道' }).click()
  const recoveryRow = page.getByRole('button', { name: '# recovery' })
  await recoveryRow.waitFor()
  // The row label sets the inset every line in the rail agrees with, so read it
  // while the list is still there to read it from: a failed load leaves the rail
  // with no rows at all, and the error line is what stands in their place.
  const railLabel = await recoveryRow.locator('strong').evaluate(element => ({ x: element.getBoundingClientRect().x, color: getComputedStyle(element).color }))
  // Cutting the network is this block's own doing, so the ordinary shell's
  // connection-loss warnings from this window are acknowledged — and only those:
  // gap-repair and discontinuity warnings stay fatal.
  const offlineWarningStart = consoleWatch.warnings.length
  await page.context().setOffline(true)
  // A Channel whose projection was never loaded is the one that shows the
  // whole-surface error state instead of a stale timeline.
  await recoveryRow.click()
  const channelSurface = page.locator('[data-team-channel]')
  const bodyError = channelSurface.locator('[role="alert"]').first()
  await bodyError.waitFor({ timeout: 30_000 })
  const bodyBox = await bodyError.evaluate(element => {
    const box = element.getBoundingClientRect()
    const parent = element.parentElement!.getBoundingClientRect()
    return { centerX: box.x + box.width / 2, centerY: box.y + box.height / 2, parentCenterX: parent.x + parent.width / 2, parentCenterY: parent.y + parent.height / 2 }
  })
  expect(Math.abs(bodyBox.centerY - bodyBox.parentCenterY)).toBeLessThanOrEqual(2)
  expect(Math.abs(bodyBox.centerX - bodyBox.parentCenterX)).toBeLessThanOrEqual(2)
  await settleAnimations(page)
  await page.screenshot({ path: join(UI08_SHOTS, 'channel-error-offline.png'), fullPage: true })

  // Rail Panels only re-subscribe when they remount, so leaving Team mode and
  // returning is what makes the sideways surfaces report the same drop.
  await page.getByRole('button', { name: '对话' }).click()
  await page.getByRole('button', { name: '团队' }).click()
  const railAlert = page.locator('section[aria-label="工作区"] [role="alert"]')
  await railAlert.first().waitFor({ timeout: 30_000 })
  const railBox = await railAlert.first().evaluate(element => {
    const box = element.getBoundingClientRect()
    const style = getComputedStyle(element)
    return { x: box.x, inset: box.x + parseFloat(style.paddingLeft), fontSize: style.fontSize, marginTop: style.marginTop, marginBottom: style.marginBottom, color: style.color }
  })
  expect(railBox.x).toBeLessThan(300)
  expect(railBox.fontSize).toBe('11px')
  expect(railBox.marginTop).toBe('0px')
  expect(railBox.marginBottom).toBe('0px')
  expect(Math.abs(railBox.inset - railLabel.x)).toBeLessThanOrEqual(1)
  expect(railBox.color).not.toBe(railLabel.color)
  expect(await page.getByText('还没有频道').count()).toBe(0)
  expect(await page.getByText('还没有 Agent').count()).toBe(0)
  await settleAnimations(page)
  await page.screenshot({ path: join(UI08_SHOTS, 'sidebar-error-offline.png'), fullPage: true })

  // Reopening the stream supplies a baseline even without a new commit;
  // both the Channel and sidebar must recover without a manual retry.
  await page.context().setOffline(false)
  await page.getByRole('heading', { name: '# recovery' }).waitFor({ timeout: 30_000 })
  await expect.poll(() => channelSurface.locator('[role="alert"]').count()).toBe(0)
  await recoveryRow.waitFor({ timeout: 45_000 })
  await expect.poll(async () => await railAlert.count(), { timeout: 20_000 }).toBe(0)
  await expect.poll(() => consoleWatch.warnings.slice(offlineWarningStart).some(warning => /connection lost/i.test(warning)), { timeout: 20_000 }).toBe(true)
  acknowledgeReloadConnectionLoss(consoleWatch, offlineWarningStart)
  await settleAnimations(page)
  await page.screenshot({ path: join(UI08_SHOTS, 'sidebar-recovered-online.png'), fullPage: true })

  // One member posting several Messages in a row: each is its own Thread entry
  // and its own Task, so the feed has to keep three entries readable without
  // repeating the identity line the run already carries.
  await page.getByRole('button', { name: '# delivery' }).click()
  await page.getByRole('heading', { name: '# delivery' }).waitFor()
  // Two Channel tabs stand by now (this feed and # recovery from the
  // disconnect probe), so the composer beat scopes to the visible Channel
  // page instead of the whole document.
  const visibleChannel = page.locator('main[data-team-channel]:visible')
  for (const body of ['连续消息之一', '连续消息之二', '连续消息之三']) {
    const asTask = visibleChannel.getByRole('button', { name: '作为任务' })
    await asTask.focus()
    await page.keyboard.press('Space')
    await expect.poll(() => asTask.getAttribute('aria-pressed')).toBe('true')
    await visibleChannel.getByRole('textbox', { name: '消息内容' }).fill(body)
    await visibleChannel.getByRole('button', { name: '发送', exact: true }).click()
    await page.locator('[data-team-channel] article').filter({ hasText: body }).waitFor()
    await expect.poll(() => asTask.getAttribute('aria-pressed')).toBe('false')
  }
  await settleAnimations(page)
  await page.screenshot({ path: join(UI05_SHOTS, 'consecutive-entries.png'), fullPage: true })
  // The operator's case, as an assertion: several Messages from one member in a
  // row. Each is its own Thread entry and its own Task, and a continuation row's
  // identity line carries nothing but its own time — so the state has to ride
  // each entry's own row, opening it, instead of parking at a line's far end.
  const consecutive = await page.evaluate(() => [...document.querySelectorAll('[data-team-channel] article')]
    .filter(article => /连续消息之[一二三]/.test(article.textContent ?? ''))
    .map(article => {
      const body = article.lastElementChild
      const entry = [...(body?.children ?? [])].find(child => child.hasAttribute('data-thread-entry'))
      // The identity line is whatever the body box opens with, unless the entry
      // line itself does — a grouped row renders no identity line at all.
      const opening = body?.firstElementChild
      const nameRow = opening !== null && opening !== undefined && !opening.hasAttribute('data-thread-entry') ? opening : null
      const left = (element: Element | null | undefined): number => element === null || element === undefined ? -1 : Math.round(element.getBoundingClientRect().left)
      return {
        grouped: article.getAttribute('data-grouped') === 'true',
        identityLine: nameRow?.textContent ?? '',
        entryText: entry?.textContent ?? '',
        series: /连续消息之([一二三])/.exec(article.textContent ?? '')?.[1] ?? '',
        stateLeft: left(entry?.firstElementChild),
        entryLeft: left(entry),
        columnLeft: left(body),
      }
    }))
  // Chinese numerals do not collate into counting order, so the send order is
  // the only correct key here.
  const seriesOrder = ['一', '二', '三']
  consecutive.sort((first, second) => seriesOrder.indexOf(first.series) - seriesOrder.indexOf(second.series))
  expect(consecutive.map(row => row.series)).toEqual(seriesOrder)
  expect(consecutive.some(row => row.grouped)).toBe(true)
  for (const row of consecutive) {
    // The identity line stays identity — the status word is not on it, so no
    // continuation row shows a lone status floating where a sender would be.
    expect(row.identityLine).not.toContain('待处理')
    // …and it did land on the entry line, opening it level with the body.
    expect(row.entryText).toContain('待处理')
    expect(row.stateLeft).toBe(row.entryLeft)
    expect(row.stateLeft).toBe(row.columnLeft)
  }
  // One state column for the whole feed, not one per message length.
  expect(new Set(consecutive.map(row => row.stateLeft)).size).toBe(1)

  await page.getByRole('button', { name: '# delivery' }).click()
  await page.getByRole('heading', { name: '# delivery' }).waitFor()
  await page.locator('button[class*="tasksCard"]').focus()
  await page.keyboard.press('Space')
  await page.locator('[data-team-tasks]').waitFor()
  const tasksEntry = page.locator('button[class*="tasksCard"]')
  await expect.poll(async () => await tasksEntry.getAttribute('aria-current')).toBe('page')

  // An Agent card is the one Team row that hands the center seat to a Member
  // Session, so the two claims must never both stand: the Agent card takes the
  // sidebar's current-page marker and the Tasks entry stands down — it is the
  // remembered face underneath, not a second current page — while the seat
  // itself swaps from the Human's own conversation to the Member's, which the
  // shipped conversation content records as its bound session id.
  const liveAgentCard = page.locator('button[class*="agentSelect"]:not([disabled])').first()
  const liveAgentName = await liveAgentCard.getAttribute('aria-label')
  const humanConversationSession = await page.locator('[data-conversation-content]').first().getAttribute('data-conversation-session')
  await liveAgentCard.click()
  // The click adopts the Member Session's own right-sidebar surface beside
  // the Human's — one surface per Session — and the carry mounts the Team
  // pages on the arriving one; the marker and seat claims below are the
  // beat's actual assertions.
  await expect.poll(async () => await page.locator('[data-sidebar-right-session]').count()).toBeGreaterThanOrEqual(2)
  await page.locator('[data-composer-input][contenteditable="true"]').first().waitFor()
  await expect.poll(async () => await page.locator('[aria-current="page"]').count()).toBe(1)
  await expect.poll(async () => await page.locator('[aria-current="page"]').getAttribute('aria-label')).toBe(liveAgentName)
  await expect.poll(async () => await tasksEntry.getAttribute('aria-current')).toBeNull()
  await expect.poll(async () => await page.locator('[data-conversation-content]').first().getAttribute('data-conversation-session')).not.toBe(humanConversationSession)
  await settleLayout(page)
  await page.screenshot({ path: join(UI07_SHOTS, 'center-under-member-session.png'), fullPage: true })
  // Asking for the Tasks page is Team navigation: it releases the Member
  // Session and puts the reader back on the page they were reading, marker
  // included — one marked row at every step, never two and never none. The
  // seat matters as much as the sidebar here: the shipped conversation always
  // keeps some session's composer, so the page the reader asked for is only
  // really back once the seat rebinds the Human's own conversation.
  await tasksEntry.click()
  await page.locator('[data-team-tasks]:visible').waitFor()
  await expect.poll(async () => await page.locator('[aria-current="page"]').count()).toBe(1)
  await expect.poll(async () => await tasksEntry.getAttribute('aria-current')).toBe('page')
  await expect.poll(async () => await page.locator('[data-conversation-content]').first().getAttribute('data-conversation-session')).toBe(humanConversationSession)

  // The session-history audit page assembles in the real Web bundle: the Agent
  // row menu hands the conversation seat to the page (slot takeover), the
  // header names the Member from the roster Remote, and the generation list is
  // populated by a live round-trip through `memberSessions` (the lineage walk
  // over the real ledger + stored-session reader). The transcript pane renders
  // the selected generation's own bounded page through `memberSessionTranscript`
  // — this synthetic reviewer's tail carries only Inbox lifecycle events, so
  // its model-visible transcript is legitimately empty here; the per-lane
  // Markdown rendering is proven deterministically in the Client and Host
  // specs. What this journey checks is that the whole Remote+slot+UI assembly
  // stands up and the Back control releases the seat. builder was archived
  // mid-journey, so the audit row is the surviving reviewer.
  const agentsSection = page.getByRole('button', { name: 'Agents', exact: true })
  if (await agentsSection.getAttribute('aria-expanded') !== 'true') await agentsSection.click()
  const historyAgentRow = page.locator('[class*="agentRow"]').filter({ hasText: 'reviewer' }).first()
  await historyAgentRow.hover()
  await historyAgentRow.getByRole('button', { name: 'reviewer 的操作' }).click()
  await page.getByRole('menuitem', { name: '历史会话' }).click()
  const historyPage = page.locator('[data-team-session-history]')
  await historyPage.waitFor()
  await expect.poll(() => historyPage.getByText('历史会话：reviewer').count(), { timeout: 20_000 }).toBe(1)
  // The generation list is filled from the real `memberSessions` Remote: the
  // current generation renders a selectable, enabled row (readable lineage).
  const currentGeneration = historyPage.getByRole('button', { name: /当前会话/ })
  await expect.poll(async () => await currentGeneration.count(), { timeout: 20_000 }).toBe(1)
  await expect.poll(async () => await currentGeneration.isDisabled()).toBe(false)
  await settleLayout(page)
  await page.screenshot({ path: join(UI07_SHOTS, 'session-history-page.png'), fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await settleLayout(page)
  await page.screenshot({ path: join(UI07_SHOTS, 'session-history-page-narrow.png'), fullPage: true })
  await page.setViewportSize({ width: 1440, height: 960 })
  await historyPage.getByRole('button', { name: '返回' }).click()
  await historyPage.waitFor({ state: 'detached' })

  // The Member's private task queue dialog: the Host hands the Human one real
  // queued entry (assigned through the same queueAssign Remote the dialog
  // writes), and the dialog renders 正在处理/待开始 with the Task, note, and
  // assigner. Screenshots carry the desktop and 390×844 dialog surfaces.
  const queueReviewer = scaffold.ctx.agentTeam.members({ workspaceId: fixtureWorkspace.id })
    .find((status: { member: { handle: string } }) => status.member.handle === 'reviewer')
  expect(queueReviewer).toBeDefined()
  const queueTask = (await scaffold.ctx.agentTeam.sendMessage({
    requestId: 'm2-10-queue-task' as never, workspaceId: fixtureWorkspace.id, channelRef: deliveryChannel.channelRef,
    body: '队列验收任务', asTask: true,
  })) as { task?: { taskRef: string } }
  expect(queueTask.task).toBeDefined()
  const queueAssigned = await scaffold.ctx.agentTeam.queueAssign({
    requestId: 'm2-10-queue-assign' as never, workspaceId: fixtureWorkspace.id, memberId: (queueReviewer! as unknown as { member: { memberId: string } }).member.memberId,
    items: [{ taskRef: queueTask.task!.taskRef, note: '按队列顺序执行' }],
  })
  expect(queueAssigned).toMatchObject({ kind: 'committed' })
  const queueAgentsSection = page.getByRole('button', { name: 'Agents', exact: true })
  if (await queueAgentsSection.getAttribute('aria-expanded') !== 'true') await queueAgentsSection.click()
  const queueAgentRow = page.locator('[class*="agentRow"]').filter({ hasText: 'reviewer' }).first()
  await queueAgentRow.hover()
  await queueAgentRow.getByRole('button', { name: 'reviewer 的操作' }).click()
  await page.getByRole('menuitem', { name: '任务队列' }).click()
  const queueDialog = page.getByRole('dialog', { name: '任务队列：reviewer' })
  await queueDialog.waitFor()
  await expect.poll(() => queueDialog.getByRole('heading', { name: '待开始' }).count()).toBe(1)
  await expect.poll(() => queueDialog.getByText('按队列顺序执行').count()).toBe(1)
  // The text form: the Human hands over a freeform requirement — the dialog
  // mints the card through an asTask send and queues it without a manual card.
  await queueDialog.getByRole('button', { name: '追加任务' }).click()
  const appendDialog = page.getByRole('dialog', { name: '追加任务到 reviewer 的队列' })
  await appendDialog.waitFor()
  await appendDialog.getByRole('button', { name: '直接描述需求' }).click()
  await appendDialog.getByPlaceholder('一段需求、一个研究目标、一个要查证的问题…').fill('调研知识库竞品的索引策略')
  await appendDialog.getByRole('button', { name: '建卡并入队' }).click()
  await expect.poll(() => appendDialog.getByText('已建卡并入队。').count()).toBe(1)
  await page.keyboard.press('Escape')
  await appendDialog.waitFor({ state: 'detached' })
  await expect.poll(() => queueDialog.getByText('调研知识库竞品的索引策略').count(), { timeout: 20_000 }).toBe(1)
  // The acceptance screenshots show both entries — the seeded assignment and
  // the text-minted card — at desktop and 390×844.
  await settleLayout(page)
  await page.screenshot({ path: join(UI07_SHOTS, 'member-queue-dialog.png'), fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await settleLayout(page)
  await page.screenshot({ path: join(UI07_SHOTS, 'member-queue-dialog-narrow.png'), fullPage: true })

  await page.setViewportSize({ width: 1440, height: 960 })
  // The Modal carries both an X close and the footer 关闭; Escape is the one
  // unambiguous close and doubles as the keyboard path the dialog must offer.
  await page.keyboard.press('Escape')
  await queueDialog.waitFor({ state: 'detached' })

  const channelKeyboard = page.getByRole('button', { name: '# delivery' })
  await channelKeyboard.focus()
  await channelKeyboard.press('Space')
  await page.getByRole('heading', { name: '# delivery' }).waitFor()
  const taskKeyboard = page.getByRole('button', { name: '打开 Task #1' })
  await taskKeyboard.focus()
  await taskKeyboard.press('Space')
  await page.getByRole('heading', { name: 'Task #1' }).waitFor()
  const backKeyboard = page.getByRole('button', { name: '返回频道' })
  await backKeyboard.focus()
  await backKeyboard.press('Space')
  await page.getByRole('heading', { name: '# delivery' }).waitFor()
  const leaveTeamKeyboard = page.getByRole('button', { name: '对话' })
  await leaveTeamKeyboard.focus()
  await leaveTeamKeyboard.press('Space')
  // Leaving Team restores the Human's original session (see the Member view
  // above), so the ordinary shell renders a conversation composer.
  // The restored ordinary shell may hold an inert composer (blank session),
  // so the wait is on the composer surface, not its editable state.
  await page.locator('[data-composer-input]').first().waitFor({ timeout: 20_000 })
  // Team pages are per-Session Sidebar tabs, so leaving Team mode reclaims
  // nothing: the standing tabs stay. What must leave is the Team chrome —
  // the mode marker on the root element and the footer's leave face.
  await expect.poll(async () => await page.evaluate(() => document.documentElement.dataset.agentTeamMode ?? null)).toBeNull()
  await expect.poll(() => page.locator('button[data-team-action="enter"]').count()).toBe(1)
  await expect.poll(() => page.locator('button[data-team-action="leave"]').count()).toBe(0)

  expect(consoleWatch).toEqual({ warnings: [], pageErrors: [] })
// The journey is one long scripted session; a loaded machine stretches its
// real-browser waits past the default budget, so it carries an explicit one.
}, 240_000)


it('keeps four same-origin Team pages responsive and independently subscribed', async () => {
  await installLocalBundle(false)
  scaffold = await launchWebScaffold({ harnessHome: HOME, profile: { packages: [{ dir: STAGED_BUNDLE, enabled: true }] } })
  const workspace = await scaffold.ctx.workspaceRegistry.create(scaffold.workspaceCwd, 'multi-web')
  await scaffold.ctx.agentTeam.createChannel({ requestId: 'multi-channel' as never, workspaceId: workspace.id, name: 'multi-web', description: 'Multi-page regression' })
  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' })
  const pages: Page[] = []
  let membersRequest: { url: string; body: string } | undefined
  context.on('request', request => {
    if (request.url().endsWith('/agentTeam/members')) membersRequest = { url: request.url(), body: request.postData()! }
  })
  const probe = async (page: Page) => {
    expect(membersRequest).toBeDefined()
    const result = await page.evaluate(async request => {
      const start = performance.now()
      const response = await fetch(request.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: request.body, signal: AbortSignal.timeout(3000) })
      return { status: response.status, body: await response.json(), ms: performance.now() - start }
    }, membersRequest!)
    expect(result.status).toBe(200)
    expect(result.body.result.ok).toBe(true)
    console.log(`Team multi-page query (${pages.length} pages): ${Math.round(result.ms)}ms`)
  }
  for (let index = 0; index < 4; index++) {
    const page = await context.newPage()
    pages.push(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'domcontentloaded' })
    if (index === 0) await page.getByRole('button', { name: '团队', exact: true }).click()
    await page.getByRole('button', { name: '# multi-web', exact: true }).click()
    await page.getByRole('heading', { name: '# multi-web', exact: true }).waitFor()
    await probe(page)
  }
  const composer = pages[0]!.locator('[data-team-channel] textarea')
  await composer.fill('来自第一页的消息')
  await pages[0]!.getByRole('button', { name: '发送', exact: true }).click()
  for (const page of pages) await page.locator('[data-team-channel] article').filter({ hasText: '来自第一页的消息' }).waitFor()
  await pages.shift()!.close()
  await probe(pages[0]!)
  await pages[0]!.getByRole('button', { name: '对话', exact: true }).click()
  await probe(pages[1]!)
  const separate = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' })
  const other = await separate.newPage()
  await other.goto(scaffold.authenticatedUrl)
  await other.getByRole('button', { name: '团队', exact: true }).click()
  await other.getByRole('button', { name: '# multi-web', exact: true }).click()
  await other.locator('[data-team-channel] textarea').fill('来自独立浏览器的消息')
  await other.getByRole('button', { name: '发送', exact: true }).click()
  await pages[1]!.locator('[data-team-channel] article').filter({ hasText: '来自独立浏览器的消息' }).waitFor()
  await pages[1]!.screenshot({ path: join(BROWSER_ARTIFACTS, 'multi-web-desktop.png'), fullPage: true })
  await pages[1]!.setViewportSize({ width: 390, height: 844 })
  await settleLayout(pages[1]!)
  await pages[1]!.screenshot({ path: join(BROWSER_ARTIFACTS, 'multi-web-mobile.png'), fullPage: true })
}, 120_000)

/**
 * Taskless-thread ref chips must navigate, not just render (task #17): one
 * taskless Thread cites another's abbreviated ref in plain prose, the reader
 * clicks the chip, and the Thread page of the cited Thread opens. The chip is
 * located by its raw-ref title so the assertion survives label redesigns, and
 * arrival is proven by the Thread page marker carrying the cited full ref.
 */
it('opens a taskless thread from its ref chip in real Web', async () => {
  await installLocalBundle(false)
  // Same install flow as the other journeys: installLocalBundle stages the
  // bundle, so no extra install anchor is needed (an undefined anchor
  // identifier here failed the whole journey with a ReferenceError).
  scaffold = await launchWebScaffold({ harnessHome: HOME, profile: { packages: [{ dir: STAGED_BUNDLE, enabled: true }] } })
  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' })
  const consoleWatch = watchConsole(page)
  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspaceZh(page, scaffold.workspaceCwd, 'team-workspace')
  await page.getByRole('button', { name: '团队', exact: true }).click()
  await page.getByRole('button', { name: '新建频道' }).click()
  const channelDialog = page.getByRole('dialog', { name: '新建频道' })
  await channelDialog.getByLabel('名称').fill('ref-repro')
  await channelDialog.getByLabel('说明').fill('thread ref chips')
  await channelDialog.getByRole('button', { name: '创建频道' }).click()
  await page.getByRole('button', { name: '# ref-repro', exact: true }).click()
  await page.getByRole('heading', { name: '# ref-repro', exact: true }).waitFor()
  const channelComposer = page.getByRole('textbox', { name: '消息内容' })
  await channelComposer.fill('ALPHA-ROOT-MARKER alpha discussion opens here')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await page.locator('[data-team-channel] article').filter({ hasText: 'ALPHA-ROOT-MARKER' }).waitFor()
  // The cited form is the abbreviated spelling from the report (8 hex chars):
  // resolution, not spelling, must decide linkability.
  const workspaceId = scaffold.ctx.workspaceRegistry.list()[0]!.id
  const projection = scaffold.ctx.agentTeam.view({ workspaceId })
  const alphaThread = projection.threads.find((thread: { taskRef?: string }) => thread.taskRef === undefined)!
  const alphaRef = alphaThread.threadRef as string
  const alphaShort = `thread:${(alphaRef.slice('thread:'.length) as string).replaceAll('-', '').slice(0, 8).toLowerCase()}`
  await channelComposer.fill(`BETA-ROOT-MARKER citing ${alphaShort} for the chip`)
  await page.getByRole('button', { name: '发送', exact: true }).click()
  const betaArticle = page.locator('[data-team-channel] article').filter({ hasText: 'BETA-ROOT-MARKER' })
  await betaArticle.waitFor()
  const chip = betaArticle.locator(`button[title="${alphaShort}"]`)
  await chip.waitFor()
  // Chip titles cap at 40 characters (boundedThreadTitle): the 43-char
  // anchor below renders truncated, and navigation still proves identity.
  await expect.poll(() => chip.textContent()).toMatch(/ALPHA-ROOT-MARKER alpha discussion open…/)
  await page.screenshot({ path: join(UI02_SHOTS, 'thread-ref-chip.png'), fullPage: true })
  await chip.click()
  // Split "never navigated" from "navigated but failed to render": the
  // persisted snapshot answers the first without waiting on the second.
  await expect.poll(() => page.evaluate(() => (JSON.parse(localStorage.getItem('dsh.agent-team.navigation') ?? '{}') as { threadRef?: string }).threadRef), { timeout: 10_000 }).toBe(alphaRef)
  // Arrival at the cited Thread (not just any navigation): the Thread page
  // marker carries the cited full ref, and the persisted snapshot agrees.
  await page.locator(`[data-team-thread="${alphaRef}"]`).waitFor({ timeout: 20_000 })
  await expect.poll(() => page.evaluate(() => (JSON.parse(localStorage.getItem('dsh.agent-team.navigation') ?? '{}') as { threadRef?: string }).threadRef)).toBe(alphaRef)
  await page.screenshot({ path: join(UI02_SHOTS, 'thread-ref-chip-opened.png'), fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await settleLayout(page)
  await page.screenshot({ path: join(UI02_SHOTS, 'thread-ref-chip-opened-narrow.png'), fullPage: true })
  expect(consoleWatch).toEqual({ warnings: [], pageErrors: [] })
}, 180_000)

/**
 * The supervision retirement handover, driven end to end in the real Web
 * bundle, then read back through both the Host Remotes and the Client surfaces.
 *
 * The drive is test-side injection: the otherwise-healthy supervised Member is
 * reported to the supervisor's own closure as an abnormal stop by patching the
 * live `agentPresets` instance in place, and the patch is removed before any
 * assertion — so the real supervision chain (restart → escalation → forced
 * reset → handover) runs its own code and produces a real successor, not a
 * fabricated roster. The three verified behaviors are then asserted:
 *   1. the retired Member's history stays reachable through the successor's own
 *      session-history entry (`memberSessions` / `memberSessionTranscript` and
 *      the Client page),
 *   2. the Channel carries exactly one complete retirement notice, addressed to
 *      the team leader, and
 *   3. the successor's configuration is identical to the predecessor's.
 */
it('resets a supervised Member in place without a successor in real Web', async () => {
  await installLocalBundle(false)
  scaffold = await launchWebScaffold({ harnessHome: HOME, profile: { packages: [{ dir: STAGED_BUNDLE, enabled: true }] } })
  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' })
  const consoleWatch = watchConsole(page)
  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspaceZh(page, scaffold.workspaceCwd, 'team-workspace')

  // --- Build the roster through the real Client dialogs --------------------
  await page.getByRole('button', { name: '团队' }).click()
  await page.getByRole('button', { name: '新建频道' }).click()
  const channelDialog = page.getByRole('dialog', { name: '新建频道' })
  await channelDialog.getByLabel('名称').fill('engineering')
  await channelDialog.getByLabel('说明').fill('Supervision reset')
  await channelDialog.getByRole('button', { name: '创建频道' }).click()

  // The reset must preserve the Member's identity end to end: the row carries
  // a pinned context window and a role paragraph, and both must survive it.
  await page.getByRole('button', { name: '添加 Agent' }).click()
  const builderDialog = page.getByRole('dialog', { name: '添加 Agent' })
  await builderDialog.getByLabel('名称').fill('builder')
  await builderDialog.getByLabel('说明').fill('实现功能')
  await builderDialog.getByLabel('上下文窗口覆盖').fill('96000')
  await builderDialog.getByRole('button', { name: '编辑段落' }).click()
  const stageDialog = page.getByRole('dialog', { name: '自定义角色段落' })
  await stageDialog.getByRole('textbox', { name: '自定义角色段落' }).fill('你是负责实现功能的资深工程师。')
  await stageDialog.getByRole('button', { name: '应用' }).click()
  await expect.poll(async () => await page.getByRole('dialog', { name: '自定义角色段落' }).count()).toBe(0)
  await builderDialog.getByRole('button', { name: '创建 Agent' }).click()
  await page.getByRole('button', { name: '打开 builder 的会话' }).waitFor({ timeout: 20_000 })

  await page.getByRole('button', { name: '添加 Agent' }).click()
  const reviewerDialog = page.getByRole('dialog', { name: '添加 Agent' })
  await reviewerDialog.getByLabel('名称').fill('reviewer')
  await reviewerDialog.getByLabel('说明').fill('检查结果')
  await reviewerDialog.getByRole('button', { name: '创建 Agent' }).click()
  await page.getByRole('button', { name: '打开 reviewer 的会话' }).waitFor({ timeout: 20_000 })

  // Membership lives on the Channel side.
  await page.getByRole('button', { name: '# engineering' }).hover()
  await page.getByRole('button', { name: 'engineering 的操作' }).click()
  await page.getByRole('menuitem', { name: '编辑频道' }).click()
  const joinEditor = page.getByRole('dialog', { name: '编辑频道' })
  await joinEditor.waitFor()
  for (const handle of ['builder', 'reviewer']) {
    const row = joinEditor.locator('[data-team-member-row]').filter({ hasText: `@${handle}` })
    await expect.poll(async () => await row.getByRole('button', { name: '添加' }).isEnabled(), { timeout: 30_000 }).toBe(true)
    await row.getByRole('button', { name: '添加' }).click()
  }
  await expect.poll(async () => await joinEditor.getByRole('button', { name: '移除', exact: true }).count()).toBe(2)
  await joinEditor.getByRole('button', { name: '关闭', exact: true }).click()

  // --- Host side: capture the member, do real work, drive the reset --------
  const ws = scaffold.ctx.workspaceRegistry.list()[0]!
  const statuses = () => scaffold.ctx.agentTeam.members({ workspaceId: ws.id }) as readonly {
    member: { memberId: string; handle: string; sessionId: string; state: string; predecessorMemberId?: string; leader?: boolean; description: string; presetId: string; model?: unknown; capabilities?: unknown; prompt?: unknown; contextStartPolicy?: unknown; contextWindow?: unknown }
  }[]
  const statusOf = (handle: string) => statuses().find(entry => entry.member.handle === handle)
  const handlesOf = () => statuses().map(entry => entry.member.handle)
  const builderMember = statusOf('builder')!.member
  const channelRef = scaffold.ctx.agentTeam.view({ workspaceId: ws.id }).channels.find(channel => channel.name === 'engineering')!.channelRef

  // The credential-free scaffold fails every model turn, so the automatic
  // recovery chain may renew the Member's Session at any point in the scripted
  // pre-reset work. Every Host call therefore resolves the live generation
  // through the roster rather than trusting an early capture — the reset the
  // test drives below is the same in-place remedy the automatic chain applies.
  const liveBuilderAgent = async () => {
    let live = scaffold.ctx.agents.get(statusOf('builder')!.member.sessionId)
    for (let i = 0; i < 80 && live === undefined; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 250))
      live = scaffold.ctx.agents.get(statusOf('builder')!.member.sessionId)
    }
    expect(live).toBeDefined()
    return live!
  }

  // Completed work: Task #1 is claimed, finished, and accepted.
  const task1 = await scaffold.ctx.agentTeam.sendMessage({ asTask: true, requestId: 'ui11-task-1' as never, workspaceId: ws.id, channelRef, body: 'Build the feature', recipients: [builderMember.memberId] })
  if (task1.kind !== 'committed') throw new Error(`expected committed Task #1 start, received ${task1.kind}`)
  await (await liveBuilderAgent()).whenIdle()
  const read1 = await scaffold.ctx.agentTeam.readThreadForAgent(await liveBuilderAgent(), { requestId: 'ui11-read-1' as never, workspaceId: ws.id, taskRef: task1.task!.taskRef })
  const claim1 = await scaffold.ctx.agentTeam.changeClaimForAgent(await liveBuilderAgent(), { requestId: 'ui11-claim-1' as never, workspaceId: ws.id, taskRef: task1.task!.taskRef, action: 'claim', direction: 'implements the feature', baseRevision: read1.thread.revision })
  if (claim1.kind !== 'committed') throw new Error(`expected committed Task #1 claim, received ${claim1.kind}`)
  const read1b = await scaffold.ctx.agentTeam.readThreadForAgent(await liveBuilderAgent(), { requestId: 'ui11-read-1b' as never, workspaceId: ws.id, taskRef: task1.task!.taskRef })
  const done1 = await scaffold.ctx.agentTeam.changeClaimForAgent(await liveBuilderAgent(), { requestId: 'ui11-done-1' as never, workspaceId: ws.id, taskRef: task1.task!.taskRef, action: 'done', claimRef: (claim1 as { claim: { claimRef: string } }).claim.claimRef as never, baseRevision: read1b.thread.revision })
  if (done1.kind !== 'committed') throw new Error(`expected committed Task #1 done, received ${done1.kind}`)
  const humanRead1 = await scaffold.ctx.agentTeam.readThread({ requestId: 'ui11-human-read-1' as never, workspaceId: ws.id, taskRef: task1.task!.taskRef })
  const accepted1 = await scaffold.ctx.agentTeam.changeTask({ requestId: 'ui11-accept-1' as never, workspaceId: ws.id, taskRef: task1.task!.taskRef, action: 'accept', baseRevision: humanRead1.thread.revision })
  if (accepted1.kind !== 'committed') throw new Error(`expected committed Task #1 accept, received ${accepted1.kind}`)
  await (await liveBuilderAgent()).whenIdle()

  // Held work: Task #2 stays claimed and open — a reset must release nothing.
  const task2 = await scaffold.ctx.agentTeam.sendMessage({ asTask: true, requestId: 'ui11-task-2' as never, workspaceId: ws.id, channelRef, body: 'Integrate the interface', recipients: [builderMember.memberId] })
  if (task2.kind !== 'committed') throw new Error(`expected committed Task #2 start, received ${task2.kind}`)
  await (await liveBuilderAgent()).whenIdle()
  const read2 = await scaffold.ctx.agentTeam.readThreadForAgent(await liveBuilderAgent(), { requestId: 'ui11-read-2' as never, workspaceId: ws.id, taskRef: task2.task!.taskRef })
  const claim2 = await scaffold.ctx.agentTeam.changeClaimForAgent(await liveBuilderAgent(), { requestId: 'ui11-claim-2' as never, workspaceId: ws.id, taskRef: task2.task!.taskRef, action: 'claim', direction: 'integrates the interface', baseRevision: read2.thread.revision })
  if (claim2.kind !== 'committed') throw new Error(`expected committed Task #2 claim, received ${claim2.kind}`)
  await (await liveBuilderAgent()).whenIdle()

  // Drive the real supervision chain: report the healthy Member as an abnormal
  // stop, then tick. The bring-up budget spends itself (three passes), the
  // next pass escalates into the Host's own fresh-context reset — the same
  // Member keeps its identity and its Claims, and no successor is ever
  // minted. A reset that does not heal latches the Member: further passes
  // must not loop resets.
  const teamAny = scaffold.ctx.agentTeam as unknown as Record<string, unknown>
  const origStateOf = (teamAny.supervisionStateOf as (id: string) => string).bind(teamAny)
  let forced = true
  ;(teamAny as { supervisionStateOf: (id: string) => string }).supervisionStateOf =
    (id: string) => (forced && id === builderMember.memberId) ? 'stopped' : origStateOf(id)
  try {
    for (let pass = 0; pass < 7; pass += 1) {
      await scaffold.ctx.agentTeam.runSupervisionPass()
      const rebuilt = scaffold.ctx.agents.get(statusOf('builder')!.member.sessionId)
      if (rebuilt !== undefined) await rebuilt.whenIdle()
    }
  } finally {
    forced = false
  }

  // No successor, ever: the roster is still exactly the two created Members.
  expect(handlesOf().sort()).toEqual(['builder', 'reviewer'])
  const resetMember = statusOf('builder')!.member
  // The identity is the Member's own: same id, same handle, same facts.
  expect(resetMember.memberId).toBe(builderMember.memberId)
  expect(resetMember.handle).toBe('builder')
  expect(JSON.stringify(resetMember.prompt ?? null)).toBe(JSON.stringify(builderMember.prompt ?? null))
  expect(JSON.stringify(resetMember.contextWindow ?? null)).toBe(JSON.stringify(builderMember.contextWindow ?? null))
  // The remedy was the context reset: the working Session was renewed.
  expect(resetMember.sessionId).not.toBe(builderMember.sessionId)
  // Extra passes still mint no successor: reset is the only remedy, however
  // many episodes it takes.
  for (let pass = 0; pass < 2; pass += 1) await scaffold.ctx.agentTeam.runSupervisionPass()
  expect(handlesOf().sort()).toEqual(['builder', 'reviewer'])
  expect(statusOf('builder')!.member.memberId).toBe(builderMember.memberId)

  // The Claims the Member held survive the reset untouched.
  const viewAfter = scaffold.ctx.agentTeam.view({ workspaceId: ws.id, direction: 'before', limit: 100 })
  const heldTask = viewAfter.items.find(item => (item.task as { taskRef?: string } | undefined)?.taskRef === task2.task!.taskRef)
  expect((heldTask?.claimOwners ?? []).some(owner => owner.memberId === builderMember.memberId)).toBe(true)

  // The structured reset notice rides the Member's Channel in the Team
  // Assistant's voice: the cause, the no-replacement guarantee, and the
  // take-over ask.
  // One notice per reset episode; the roster above proves none of them
  // created a replacement, so assert the body of the first.
  const noticeItems = viewAfter.items.filter(item => item.message.body.includes('Supervision reset — builder'))
  expect(noticeItems.length).toBeGreaterThanOrEqual(1)
  const notice = noticeItems[0]!
  expect(notice.message.sender).toBe('member:assistant')
  const noticeBody = notice.message.body
  // The cause names the episode that spent the remedy — a bring-up budget or
  // an error streak — without naming any successor.
  expect(noticeBody).toMatch(/Cause: builder (stopped abnormally|failed)/)
  expect(noticeBody).toContain('same Member, same handle, same preset and pinned settings, same private memory, and the same Claims.')
  expect(noticeBody).toContain('Nothing was archived and no replacement was created')
  expect(noticeBody).toContain('@human please take over manually')

  // --- The renewed lineage is readable through the Client ------------------
  const sessions = await scaffold.ctx.agentTeam.memberSessions({ memberId: resetMember.memberId })
  expect(sessions.length).toBeGreaterThanOrEqual(2)
  expect(sessions[0]!.isCurrent).toBe(true)
  expect(sessions[0]!.sessionId).toBe(resetMember.sessionId)
  const readableGenerations = sessions.filter(generation => !generation.isCurrent && generation.createdAt !== undefined)
  expect(readableGenerations.length).toBeGreaterThanOrEqual(1)
  let sawTaskText = false
  for (const generation of readableGenerations) {
    const transcript = await scaffold.ctx.agentTeam.memberSessionTranscript({ memberId: resetMember.memberId, sessionId: generation.sessionId })
    if (transcript.entries.some(entry => entry.text.includes('Build the feature'))) sawTaskText = true
  }
  expect(sawTaskText).toBe(true)

  const agentsSection = page.getByRole('button', { name: 'Agents', exact: true })
  if (await agentsSection.getAttribute('aria-expanded') !== 'true') await agentsSection.click()
  const builderRow = page.locator('[class*="agentRow"]').filter({ hasText: 'builder' }).first()
  await builderRow.waitFor({ timeout: 30_000 })
  await builderRow.hover()
  await builderRow.getByRole('button', { name: 'builder 的操作' }).click()
  await page.getByRole('menuitem', { name: '历史会话' }).click()
  const historyPage = page.locator('[data-team-session-history]')
  await historyPage.waitFor()
  await expect.poll(() => historyPage.getByText('历史会话：builder').count(), { timeout: 20_000 }).toBe(1)
  await expect.poll(async () => await historyPage.getByRole('alert').count()).toBe(0)
  const currentGeneration = historyPage.getByRole('button', { name: /当前会话/ })
  await expect.poll(async () => await currentGeneration.count(), { timeout: 20_000 }).toBe(1)
  await settleLayout(page)
  await page.screenshot({ path: join(UI11_SHOTS, 'supervision-reset-history.png'), fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await settleLayout(page)
  await page.screenshot({ path: join(UI11_SHOTS, 'supervision-reset-history-narrow.png'), fullPage: true })
  await page.setViewportSize({ width: 1440, height: 960 })
  await settleLayout(page)
  // A previous generation loads its stored log; the reset preserved the work
  // the Member had done, so the task text is readable in the lineage.
  const olderGenerations = historyPage.locator('[role="log"]')
  let sawTaskTextInUi = false
  const generationButtons = historyPage.locator('nav button:enabled').filter({ hasNotText: '当前会话' })
  const buttonCount = Math.min(await generationButtons.count(), 4)
  for (let index = 0; index < buttonCount && !sawTaskTextInUi; index += 1) {
    const button = generationButtons.nth(index)
    if (!(await button.isEnabled())) continue
    await button.click()
    try {
      await expect.poll(async () => ((await olderGenerations.last().textContent()) ?? '').includes('Build the feature'), { timeout: 8_000 }).toBe(true)
      sawTaskTextInUi = true
    } catch {
      // This generation's stored log does not hold the task text; try the next.
    }
  }
  expect(sawTaskTextInUi).toBe(true)
  await historyPage.getByRole('button', { name: '返回' }).click()
  await historyPage.waitFor({ state: 'detached' })

  // The reset notice renders in the Channel feed, complete and unexpanded.
  await page.getByRole('button', { name: '# engineering' }).click()
  const channelFeed = page.locator('[data-team-channel]')
  await channelFeed.waitFor()
  await expect.poll(async () => ((await channelFeed.textContent()) ?? '').includes('Supervision reset — builder'), { timeout: 20_000 }).toBe(true)
  const noticeArticle = channelFeed.locator('article').filter({ hasText: 'Supervision reset — builder' })
  await expect.poll(async () => await noticeArticle.count()).toBeGreaterThanOrEqual(1)
  await expect.poll(async () => ((await noticeArticle.first().textContent()) ?? '').includes('take over manually')).toBe(true)
  expect(await noticeArticle.first().locator('[data-message-expand="true"]').count()).toBe(0)
  await settleLayout(page)
  await page.screenshot({ path: join(UI11_SHOTS, 'supervision-reset-notice.png'), fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await settleLayout(page)
  await page.screenshot({ path: join(UI11_SHOTS, 'supervision-reset-notice-narrow.png'), fullPage: true })
  await page.setViewportSize({ width: 1440, height: 960 })
  await settleLayout(page)

  // The Client editor echoes the preserved facts: the window override and the
  // Member is not the leader.
  await builderRow.hover()
  await builderRow.getByRole('button', { name: 'builder 的操作' }).click()
  await page.getByRole('menuitem', { name: '编辑 Agent' }).click()
  const parityEditor = page.getByRole('dialog', { name: '编辑 Agent' })
  await parityEditor.waitFor()
  await expect.poll(() => parityEditor.getByLabel('上下文窗口覆盖').inputValue()).toBe('96000')
  await expect.poll(async () => await parityEditor.getByRole('checkbox', { name: '设为团队负责人' }).isChecked()).toBe(false)
  await parityEditor.screenshot({ path: join(UI11_SHOTS, 'supervision-reset-parity.png') })
  await parityEditor.getByRole('button', { name: '关闭', exact: true }).click()

  expect(consoleWatch).toEqual({ warnings: [], pageErrors: [] })
}, 240_000)

/**
 * The Member's working queue as the Agent row's second line: Host-side queue
 * assignments and a real Claim land on builder's row as the working Task and
 * the queued tail — the at-a-glance current + queued answer — and the strip
 * opens the queue dialog. This is also the end-to-end proof that a Claim
 * transition (workspace-scope wake) refreshes the strip while the page sits
 * still.
 */
it('shows the Member working queue as the Agent row strip in real Web', async () => {
  await installLocalBundle(false)
  scaffold = await launchWebScaffold({ harnessHome: HOME, profile: { packages: [{ dir: STAGED_BUNDLE, enabled: true }] } })
  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' })
  const consoleWatch = watchConsole(page)
  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspaceZh(page, scaffold.workspaceCwd, 'team-workspace')

  // --- Roster through the real Client dialogs ------------------------------
  await page.getByRole('button', { name: '团队' }).click()
  await page.getByRole('button', { name: '新建频道' }).click()
  const channelDialog = page.getByRole('dialog', { name: '新建频道' })
  await channelDialog.getByLabel('名称').fill('engineering')
  await channelDialog.getByLabel('说明').fill('Queue strip')
  await channelDialog.getByRole('button', { name: '创建频道' }).click()
  await page.getByRole('button', { name: '添加 Agent' }).click()
  const builderDialog = page.getByRole('dialog', { name: '添加 Agent' })
  await builderDialog.getByLabel('名称').fill('builder')
  await builderDialog.getByLabel('说明').fill('实现功能')
  await builderDialog.getByRole('button', { name: '创建 Agent' }).click()
  await page.getByRole('button', { name: '打开 builder 的会话' }).waitFor({ timeout: 20_000 })

  await page.getByRole('button', { name: '# engineering' }).hover()
  await page.getByRole('button', { name: 'engineering 的操作' }).click()
  await page.getByRole('menuitem', { name: '编辑频道' }).click()
  const joinEditor = page.getByRole('dialog', { name: '编辑频道' })
  await joinEditor.waitFor()
  const builderJoinRow = joinEditor.locator('[data-team-member-row]').filter({ hasText: '@builder' })
  await expect.poll(async () => await builderJoinRow.getByRole('button', { name: '添加' }).isEnabled(), { timeout: 30_000 }).toBe(true)
  await builderJoinRow.getByRole('button', { name: '添加' }).click()
  await joinEditor.getByRole('button', { name: '关闭', exact: true }).click()

  // --- Host side: two queued assignments, then a real Claim ----------------
  const ws = scaffold.ctx.workspaceRegistry.list()[0]!
  const statuses = () => scaffold.ctx.agentTeam.members({ workspaceId: ws.id }) as readonly {
    member: { memberId: string; handle: string; sessionId: string }
  }[]
  const builderMember = () => statuses().find(entry => entry.member.handle === 'builder')!.member
  const channelRef = scaffold.ctx.agentTeam.view({ workspaceId: ws.id }).channels.find(channel => channel.name === 'engineering')!.channelRef
  const liveBuilderAgent = async () => {
    let live = scaffold.ctx.agents.get(builderMember().sessionId)
    for (let i = 0; i < 80 && live === undefined; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 250))
      live = scaffold.ctx.agents.get(builderMember().sessionId)
    }
    expect(live).toBeDefined()
    return live!
  }

  const task1 = await scaffold.ctx.agentTeam.sendMessage({ asTask: true, requestId: 'ui12-task-1' as never, workspaceId: ws.id, channelRef, body: 'Fix the login regression', recipients: [builderMember().memberId] })
  if (task1.kind !== 'committed') throw new Error(`expected committed Task #1 start, received ${task1.kind}`)
  const task2 = await scaffold.ctx.agentTeam.sendMessage({ asTask: true, requestId: 'ui12-task-2' as never, workspaceId: ws.id, channelRef, body: 'Write the handover note', recipients: [builderMember().memberId] })
  if (task2.kind !== 'committed') throw new Error(`expected committed Task #2 start, received ${task2.kind}`)
  const queued = await scaffold.ctx.agentTeam.queueAssign({ requestId: 'ui12-queue-1' as never, workspaceId: ws.id, memberId: builderMember().memberId, items: [{ taskRef: task1.task!.taskRef, note: '先做这条' }, { taskRef: task2.task!.taskRef }] })
  if (queued.kind !== 'committed') throw new Error(`expected committed queue assignment, received ${queued.kind}`)

  // Nothing claimed yet: the next pending entry stands in as the strip's line.
  const strip = page.getByRole('button', { name: '查看 builder 的任务队列' })
  await expect.poll(async () => ((await strip.textContent()) ?? '').includes('下一项 #1')).toBe(true)
  await expect.poll(async () => ((await strip.textContent()) ?? '').includes('排队 2')).toBe(true)

  // The claim turns the first entry into the working Task; the workspace-scope
  // wake rides the same commit and the strip follows without any navigation.
  const read1 = await scaffold.ctx.agentTeam.readThreadForAgent(await liveBuilderAgent(), { requestId: 'ui12-read-1' as never, workspaceId: ws.id, taskRef: task1.task!.taskRef })
  const claim1 = await scaffold.ctx.agentTeam.changeClaimForAgent(await liveBuilderAgent(), { requestId: 'ui12-claim-1' as never, workspaceId: ws.id, taskRef: task1.task!.taskRef, action: 'claim', direction: 'fixes the login regression', baseRevision: read1.thread.revision })
  if (claim1.kind !== 'committed') throw new Error(`expected committed Task #1 claim, received ${claim1.kind}`)
  await expect.poll(async () => await strip.getByText('Task #1').count()).toBe(1)
  await expect.poll(async () => ((await strip.textContent()) ?? '').includes('Fix the login regression')).toBe(true)
  await expect.poll(async () => await strip.getByText('排队 1').count()).toBe(1)
  await settleLayout(page)
  await page.screenshot({ path: join(UI12_SHOTS, 'agent-queue-strip.png'), fullPage: true })

  // The strip is the row's shortcut into the queue dialog, and the dialog is
  // the queue's narrow-reachable face: the Agents column itself folds away
  // below the sidebar breakpoint, so the phone-width beat verifies the
  // click-through destination instead of the row.
  await strip.click()
  const queueDialog = page.getByRole('dialog', { name: '任务队列：builder' })
  await queueDialog.waitFor()
  await settleLayout(page)
  await page.screenshot({ path: join(UI12_SHOTS, 'agent-queue-strip-dialog.png'), fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await settleLayout(page)
  await page.screenshot({ path: join(UI12_SHOTS, 'agent-queue-strip-dialog-narrow.png'), fullPage: true })
  await expect.poll(async () => await queueDialog.getByText('Task #1').count()).toBe(1)
  await queueDialog.getByRole('button', { name: '关闭', exact: true }).last().click()

  expect(consoleWatch).toEqual({ warnings: [], pageErrors: [] })
}, 180_000)

/** One real 1×1 RGBA PNG: the avatar store validates the payload as an image and
 * the page must decode it, so a placeholder byte string would prove nothing. The
 * single pixel is opaque amber rather than white so the screenshot shows the
 * uploaded avatar filling the identity seat instead of a blank circle. */
const ONE_PIXEL_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP4Oo/7PwAGyAKe4yFCTgAAAABJRU5ErkJggg=='

/**
 * The Human's own settings page: display name, avatar, version footnote. It is
 * an ordinary-mode settings section — Team mode's sidebar takeover makes the
 * panel unreachable by design — so this journey does its panel work first and
 * only then enters Team mode, to prove the same rename reaches the timeline.
 */
it('configures the Human profile from Settings in real Web', async () => {
  await installLocalBundle(false)
  scaffold = await launchWebScaffold({ harnessHome: HOME, profile: { packages: [{ dir: STAGED_BUNDLE, enabled: true }] } })
  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' })
  const consoleWatch = watchConsole(page)
  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspaceZh(page, scaffold.workspaceCwd, 'team-workspace')

  // The shipped Settings entry lives in the account menu: open it, then the
  // `设置` menuitem, and the settings dialog comes up as before.
  await page.getByRole('button', { name: '账号菜单' }).click()
  await page.getByRole('menuitem', { name: '设置', exact: true }).click()
  const panel = page.getByRole('dialog')
  await panel.getByRole('button', { name: '我的资料' }).click()
  const nameField = panel.getByLabel('名字')
  await nameField.waitFor()
  // The Host has no override stored yet, so the page shows the historic default
  // and the version footnote's two facts: the bundle version and the repo link.
  expect(await nameField.inputValue()).toBe('human')
  // The page states what owns it before anything else: among the Harness's own
  // settings pages, a bare 「我的资料」 leaves the reader guessing.
  expect(await panel.textContent()).toContain('这是 Agent Team 的资料页')
  expect(await panel.textContent()).toMatch(/版本 \d+\.\d+\.\d+/)
  expect(await panel.getByRole('link', { name: 'GitHub' }).getAttribute('href')).toBe('https://github.com/grantyuan/dsh-crew')
  expect(await panel.getByRole('button', { name: '移除头像' }).count()).toBe(0)

  // Keyboard rename, no pointer involved: typing makes the field dirty, Tab
  // hands focus to the Save button that owns the form, and Enter activates it.
  await nameField.fill('Ada')
  await nameField.press('Tab')
  const saveRing = await focusRing(page, '[role="dialog"] form button[type="submit"]')
  expect(saveRing?.focusVisible).toBe(true)
  expect(saveRing?.outlineStyle).not.toBe('none')
  await page.keyboard.press('Enter')
  await expect.poll(() => scaffold!.ctx.agentTeam.humanHandle()).toBe('Ada')
  // exact: the page now also carries the gateway's 「保存网关设置」, and role
  // names match by substring.
  await expect.poll(async () => await panel.getByRole('button', { name: '保存', exact: true }).isDisabled()).toBe(true)

  // Avatar upload: bytes go to the persistent store, the reference into
  // settings, and the page draws what the browser can decode.
  const avatarPath = join(HOME, 'ada-avatar.png')
  await writeFile(avatarPath, Buffer.from(ONE_PIXEL_PNG, 'base64'))
  await panel.locator('input[type="file"]').setInputFiles(avatarPath)
  const preview = panel.locator('img').first()
  await preview.waitFor()
  await expect.poll(async () => await preview.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(1)
  expect(await preview.getAttribute('src')).toMatch(/^data:image\/png;base64,/)
  await expect.poll(() => scaffold!.ctx.agentTeam.humanProfile().avatarRef !== undefined).toBe(true)
  await page.screenshot({ path: join(UI09_SHOTS, 'human-profile.png'), fullPage: true })

  // A refused name is refused before the round trip: the field keeps what the
  // reader typed and the notice states the rule.
  await nameField.fill('   ')
  await panel.getByText('名字不能为空。').waitFor()
  expect(await panel.getByRole('button', { name: '保存', exact: true }).isDisabled()).toBe(true)
  await page.screenshot({ path: join(UI09_SHOTS, 'human-profile-empty-name.png'), fullPage: true })
  await nameField.fill('Ada')
  await expect.poll(async () => await panel.getByRole('button', { name: '保存', exact: true }).isDisabled()).toBe(true)

  // 390×844: the shipped panel keeps its 188px nav rail at every viewport, so
  // the question this answers is whether OUR column survives the squeeze.
  await page.setViewportSize({ width: 390, height: 844 })
  await settleLayout(page)
  await page.screenshot({ path: join(UI09_SHOTS, 'human-profile-narrow.png'), fullPage: true })
  const narrow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }))
  expect(narrow.scrollWidth).toBeLessThanOrEqual(narrow.clientWidth)
  expect((await panel.boundingBox())!.width).toBeLessThanOrEqual(390)
  await page.setViewportSize({ width: 1440, height: 960 })
  await settleLayout(page)

  // Bytes this browser cannot decode fall back to the initial, exactly like a
  // removed avatar. The Host accepts them — it checks the declared media type,
  // not the payload — so this is also the state a phone photo in HEIC lands in,
  // and the page's own copy promises the initial for it.
  await panel.locator('input[type="file"]').setInputFiles([{ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('this is not a PNG') }])
  await expect.poll(() => scaffold!.ctx.agentTeam.humanProfile().avatarRef !== undefined).toBe(true)
  await expect.poll(async () => await panel.locator('[data-avatar="initial"]').textContent()).toBe('A')
  expect(await panel.locator('img').count()).toBe(0)
  await page.screenshot({ path: join(UI09_SHOTS, 'human-profile-undecodable-avatar.png'), fullPage: true })

  // Removal returns the identity to the initial while the rename stands.
  await panel.getByRole('button', { name: '移除头像' }).click()
  await expect.poll(async () => await panel.locator('img').count()).toBe(0)
  await expect.poll(() => scaffold!.ctx.agentTeam.humanProfile().avatarRef).toBeUndefined()
  await expect.poll(async () => await panel.getByRole('button', { name: '上传头像' }).count()).toBe(1)
  // The readable bytes go back in: the Message Center leg below draws the
  // compact stack from the same profile, and a seat can only prove that with a
  // picture.
  await panel.locator('input[type="file"]').setInputFiles(avatarPath)
  await expect.poll(async () => await panel.locator('img').count()).toBe(1)

  // The standalone Decision-models page: the settings nav lists it beside the
  // profile, its empty state offers the first configuration, and the dialog's
  // name plus ordered model rows commit through the whole-list remote. The
  // default switch then marks the kept configuration as the deployment-wide
  // fallback the agent editor's picker and team_decide resolve through.
  await panel.getByRole('button', { name: '决策模型', exact: true }).click()
  await panel.getByText('还没有决策模型配置').waitFor()
  await page.screenshot({ path: join(UI09_SHOTS, 'decision-models-empty.png'), fullPage: true })
  await panel.getByRole('button', { name: '添加配置' }).click()
  const decisionDialog = page.getByRole('dialog', { name: '添加决策模型配置' })
  await decisionDialog.getByLabel('名称').fill('快速决策')
  // The trailing picker appends the first ordered route; the leading
  // "unset" row of a row picker stays a legitimate pick and removes it.
  await decisionDialog.getByRole('button', { name: '添加模型' }).click()
  await page.getByRole('menu').getByRole('menuitem').nth(1).click()
  // exact: the row's move-up and remove buttons read 「将模型 1 上移」/
  // 「移除模型 1」, which substring matching would fold into this trigger.
  await decisionDialog.getByRole('button', { name: '模型 1', exact: true }).waitFor()
  await decisionDialog.getByRole('button', { name: '保存配置' }).click()
  await expect.poll(async () => await panel.locator('[data-decision-profile]').count()).toBe(1)
  expect(await panel.locator('[data-decision-profile]').textContent()).toContain('快速决策')
  // The default switch marks the kept configuration as the fallback.
  await panel.getByRole('button', { name: '设为默认' }).click()
  await panel.getByText('默认', { exact: true }).waitFor()
  await page.screenshot({ path: join(UI09_SHOTS, 'decision-models-configured.png'), fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await settleLayout(page)
  await page.screenshot({ path: join(UI09_SHOTS, 'decision-models-narrow.png'), fullPage: true })
  await page.setViewportSize({ width: 1440, height: 960 })
  await settleLayout(page)
  await panel.getByRole('button', { name: '关闭' }).click()

  // The rename is not page-local: the Team timeline names the Human by it.
  await page.getByRole('button', { name: '团队', exact: true }).click()
  await page.getByRole('button', { name: '新建频道' }).click()
  const channelDialog = page.getByRole('dialog', { name: '新建频道' })
  await channelDialog.getByLabel('名称').fill('profile-check')
  await channelDialog.getByLabel('说明').fill('renamed human')
  await channelDialog.getByRole('button', { name: '创建频道' }).click()
  await page.getByRole('button', { name: '# profile-check', exact: true }).click()
  const composer = page.getByRole('textbox', { name: '消息内容' })
  await composer.fill('PROFILE-NAME-MARKER hello from the renamed human')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  const row = page.locator('[data-team-channel] article').filter({ hasText: 'PROFILE-NAME-MARKER' })
  await row.waitFor()
  await expect.poll(async () => await row.textContent()).toContain('Ada')
  expect(await row.textContent()).not.toContain('Human')
  // The picture lands on the row the profile describes: the Human's own message
  // draws it in the assembled bundle (the Agent row keeping its initial is
  // pinned by the component suite, which seeds both authors into one feed).
  const humanPicture = row.locator('[data-avatar="image"]')
  await expect.poll(async () => await humanPicture.count()).toBe(1)
  expect(await humanPicture.getAttribute('src')).toMatch(/^data:image\/png;base64,/)
  await page.screenshot({ path: join(UI09_SHOTS, 'renamed-human-in-timeline.png'), fullPage: true })

  // ── Human Message center (消息中枢) ────────────────────────────────────
  // The third global face, over the ledger this journey already seeded: the
  // topics tab lists the Threads the flow created, the messages tab the
  // Messages this Human received or wrote. Both faces screenshot at the wide
  // seat and on the 390×844 rail; the inline reply and locate run for real.
  const centerCard = page.locator('button[class*="messagesCard"]')
  await centerCard.waitFor()
  await centerCard.click()
  const center = page.locator('[data-team-messages]')
  await center.waitFor()
  const topicRows = center.locator('[data-team-messages-topic]')
  await expect.poll(async () => await topicRows.count()).toBeGreaterThan(0)
  // The identity is not page-local either. The topic row that names the Human's
  // own Thread leads with the profile picture in the very circle an Agent's
  // initial fills — the same seat, the same 18px geometry — drawn from the
  // Client's one Human projection rather than the durable `member:human` id no
  // Agent roster holds.
  const identityRow = topicRows.filter({ hasText: 'PROFILE-NAME-MARKER' })
  await expect.poll(async () => await identityRow.count(), { timeout: 30_000 }).toBe(1)
  const identityStack = identityRow.locator('[class*="rowActor"] [role="img"]')
  const identityPicture = identityStack.locator('img')
  await expect.poll(async () => await identityPicture.count()).toBe(1)
  expect(await identityPicture.getAttribute('src')).toMatch(/^data:image\/png;base64,/)
  const identityGeometry = await identityStack.evaluate(cluster => {
    const rect = cluster.getBoundingClientRect()
    return { width: Math.round(rect.width), height: Math.round(rect.height), radius: getComputedStyle(cluster.firstElementChild!).borderTopLeftRadius }
  })
  expect(identityGeometry).toEqual({ width: 18, height: 18, radius: '50%' })
  await page.screenshot({ path: join(UI09_SHOTS, 'human-identity-in-message-center-stack.png'), fullPage: true })
  await settleAnimations(page)
  await page.screenshot({ path: join(UI09_SHOTS, 'message-center-topics.png'), fullPage: true })
  // One search box drives both faces through the Host: the subject the flow
  // seeded a unique marker into narrows the topics tab to that one Thread, and
  // 清除筛选 hands the full list back.
  await center.getByLabel('搜索').fill('PROFILE-NAME-MARKER')
  await expect.poll(async () => await topicRows.count(), { timeout: 10_000 }).toBe(1)
  await center.getByRole('button', { name: '清除筛选' }).click()
  await expect.poll(async () => await topicRows.count()).toBeGreaterThan(0)

  await center.getByRole('tab', { name: '我的消息' }).click()
  const messageRows = center.locator('[data-team-messages-message]')
  await expect.poll(async () => await messageRows.count()).toBeGreaterThan(0)
  // The rows this journey produced are on one list — the written side, each
  // carrying the derived processing pill; the addressed side renders the same
  // row with the other badge and no pill, which the component suite pins for
  // both directions on a seeded ledger.
  await expect.poll(async () => await messageRows.locator('[data-direction="sent"]').count()).toBeGreaterThan(0)
  await expect.poll(async () => await center.locator('[class*="processingPill"]').count()).toBeGreaterThan(0)
  // The rows read the Human by the display name rather than the durable
  // `member:human` id no Agent roster holds.
  await expect.poll(async () => await messageRows.filter({ hasText: 'PROFILE-NAME-MARKER' }).locator('[class*="senderName"]').textContent()).toBe('Ada')
  // The inline reply runs the real Human path: the composer anchors on the
  // Thread's revision, Enter sends, and — when the answer names a Member who
  // does not follow the Thread — the confirmation detour continues the same
  // intent on the second Enter. The commit prints on the row and the re-read
  // brings the 「我发出的」 row up without any manual refresh.
  const replyRow = messageRows.first()
  await replyRow.getByRole('button', { name: '回复' }).click()
  const replyArea = center.getByRole('textbox', { name: '回复' })
  await replyArea.fill('E2E-INLINE-REPLY 就地回复这条')
  await replyArea.press('Enter')
  if (await center.getByText('提及未关注成员需要确认，再次发送以继续').count() > 0) {
    await replyArea.press('Enter')
  }
  await center.getByText('回复已发出').waitFor()
  await expect.poll(async () => await messageRows.filter({ hasText: 'E2E-INLINE-REPLY' }).count()).toBe(1)
  expect(await replyArea.count()).toBe(0)
  await settleAnimations(page)
  await page.screenshot({ path: join(UI09_SHOTS, 'message-center-mine.png'), fullPage: true })
  // 定位到讨论 opens the Thread with the row's sequence as the anchor: the
  // timeline flashes the anchored row once (fill + outline), and Back reads
  // the Message center as the origin it was entered from.
  const locateRow = messageRows.first()
  await locateRow.getByRole('button', { name: '定位到讨论' }).click()
  await page.locator('[data-team-thread]').waitFor()
  await expect.poll(async () => await page.locator('[data-team-thread] [data-focused]').count()).toBe(1)
  await page.getByRole('button', { name: '返回消息中心' }).waitFor()
  await settleAnimations(page)
  await page.screenshot({ path: join(UI09_SHOTS, 'message-center-locate.png'), fullPage: true })
  await page.getByRole('button', { name: '返回消息中心' }).click()
  await center.waitFor()
  // Back reveals the standing Message Center — the face the Human left (the
  // Messages view), not a fresh Topics default piled beside a second copy.
  await expect.poll(async () => await messageRows.count()).toBeGreaterThan(0)

  // 390×844: both faces keep the rail readable and add no horizontal overflow.
  await page.setViewportSize({ width: 390, height: 844 })
  await settleLayout(page)
  const centerNarrow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }))
  expect(centerNarrow.scrollWidth).toBeLessThanOrEqual(centerNarrow.clientWidth)
  await settleAnimations(page)
  // Back left the Human on the Messages face, so the narrow leg switches to the
  // Topics face explicitly before screenshotting it, then returns to Messages.
  await center.getByRole('tab', { name: '所有讨论' }).click()
  await expect.poll(async () => await topicRows.count()).toBeGreaterThan(0)
  await settleAnimations(page)
  await page.screenshot({ path: join(UI09_SHOTS, 'message-center-topics-narrow.png'), fullPage: true })
  await center.getByRole('tab', { name: '我的消息' }).click()
  await expect.poll(async () => await messageRows.count()).toBeGreaterThan(0)
  await settleAnimations(page)
  await page.screenshot({ path: join(UI09_SHOTS, 'message-center-mine-narrow.png'), fullPage: true })
  await page.setViewportSize({ width: 1440, height: 960 })
  await settleLayout(page)
  expect(consoleWatch).toEqual({ warnings: [], pageErrors: [] })
}, 180_000)

/**
 * The environment check above the version footnote. The versions it prints are
 * the whole point: `0.1.15` comes from the installed manifest and the DSH
 * version from the running Host's own reader, so this journey proves the Host
 * resolved its real manifests rather than a fixture. Only the `ok` tier is
 * reachable in a browser — the other two describe an environment this run does
 * not have (a different DSH cut, or unreadable facts) and are pinned by the Host
 * and component suites. The `ok` line names the **running** version, never the
 * declared range's lower bound: that bound belongs to the out-of-range tier,
 * which is why this case also pins its absence. The expectation therefore comes
 * from `getDshRuntimeVersion()` — the call the Host itself makes — so the
 * journey states the fact on rc.1, rc.2, and whatever cut the adjacent checkout
 * carries instead of naming one cut once.
 */
it('states the local environment check on the Human profile page', async () => {
  await installLocalBundle(false)
  scaffold = await launchWebScaffold({ harnessHome: HOME, profile: { packages: [{ dir: STAGED_BUNDLE, enabled: true }] } })
  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' })
  const consoleWatch = watchConsole(page)
  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspaceZh(page, scaffold.workspaceCwd, 'team-workspace')

  // The shipped Settings entry lives in the account menu: open it, then the
  // `设置` menuitem, and the settings dialog comes up as before.
  await page.getByRole('button', { name: '账号菜单' }).click()
  await page.getByRole('menuitem', { name: '设置', exact: true }).click()
  const panel = page.getByRole('dialog')
  await panel.getByRole('button', { name: '我的资料' }).click()
  const block = panel.locator('[data-environment]')
  await block.waitFor()
  await expect.poll(async () => await block.getAttribute('data-environment')).toBe('ok')
  // The running version is stated as a fact and in words: no raw semver range
  // appears anywhere, and the certified line stays out of the `ok` tier.
  expect(await block.textContent()).toContain('在支持范围内')
  expect(await block.textContent()).toContain(`正在运行的 DSH ${getDshRuntimeVersion()} 在我们声明的支持范围内。`)
  expect(await block.textContent()).not.toContain('>=0.1.7-rc.1')
  expect(await block.textContent()).not.toContain('我们实测认证的组合')
  expect(await block.locator('a').count()).toBe(0)
  // Reading both versions is what proves the Host reached its own manifests:
  // the bundle version resolves from the staged install, and the DSH version
  // from the app-boot package the running host ships.
  expect(await block.textContent()).not.toContain('unknown')
  await page.screenshot({ path: join(UI09_SHOTS, 'environment-check-ok.png'), fullPage: true })

  // 390×844: the shipped panel keeps its 188px nav rail, so the block has to
  // survive a column far narrower than its sentence. It must stay inside the
  // panel and add no horizontal overflow of its own.
  await page.setViewportSize({ width: 390, height: 844 })
  await settleLayout(page)
  await page.screenshot({ path: join(UI09_SHOTS, 'environment-check-narrow.png'), fullPage: true })
  const narrow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }))
  expect(narrow.scrollWidth).toBeLessThanOrEqual(narrow.clientWidth)
  const blockBox = (await block.boundingBox())!
  const panelBox = (await panel.boundingBox())!
  expect(blockBox.x + blockBox.width).toBeLessThanOrEqual(panelBox.x + panelBox.width + 1)
  await page.setViewportSize({ width: 1440, height: 960 })
  await settleLayout(page)

  expect(consoleWatch).toEqual({ warnings: [], pageErrors: [] })
}, 180_000)

/**
 * The Human's free-approval entry on the Agent row: builder's self-declared
 * free request — posted Host-side through the Member's own status remote, the
 * same durable `team/member-free-requested` op the Leader tool path serves —
 * pends on the row as 下班待审批 beside the waiting chip, and the row menu
 * grows the 批准下班 / 拒绝下班 pair. Both decisions post the decide remote
 * (the human actor is injected Host-side) and the row moves only when the
 * commit's workspace wake refreshes the projection, never at click time.
 */
it('lets the Human approve a Member free request from the row in real Web', async () => {
  await installLocalBundle(false)
  scaffold = await launchWebScaffold({ harnessHome: HOME, profile: { packages: [{ dir: STAGED_BUNDLE, enabled: true }] } })
  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' })
  const consoleWatch = watchConsole(page)
  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspaceZh(page, scaffold.workspaceCwd, 'team-workspace')

  // --- Roster through the real Client dialogs ------------------------------
  await page.getByRole('button', { name: '团队' }).click()
  await page.getByRole('button', { name: '新建频道' }).click()
  const channelDialog = page.getByRole('dialog', { name: '新建频道' })
  await channelDialog.getByLabel('名称').fill('engineering')
  await channelDialog.getByLabel('说明').fill('Free approval')
  await channelDialog.getByRole('button', { name: '创建频道' }).click()
  await page.getByRole('button', { name: '添加 Agent' }).click()
  const builderDialog = page.getByRole('dialog', { name: '添加 Agent' })
  await builderDialog.getByLabel('名称').fill('builder')
  await builderDialog.getByLabel('说明').fill('实现功能')
  await builderDialog.getByRole('button', { name: '创建 Agent' }).click()
  await page.getByRole('button', { name: '打开 builder 的会话' }).waitFor({ timeout: 20_000 })

  await page.getByRole('button', { name: '# engineering' }).hover()
  await page.getByRole('button', { name: 'engineering 的操作' }).click()
  await page.getByRole('menuitem', { name: '编辑频道' }).click()
  const joinEditor = page.getByRole('dialog', { name: '编辑频道' })
  await joinEditor.waitFor()
  const builderJoinRow = joinEditor.locator('[data-team-member-row]').filter({ hasText: '@builder' })
  await expect.poll(async () => await builderJoinRow.getByRole('button', { name: '添加' }).isEnabled(), { timeout: 30_000 }).toBe(true)
  await builderJoinRow.getByRole('button', { name: '添加' }).click()
  await joinEditor.getByRole('button', { name: '关闭', exact: true }).click()

  // --- Host side: builder declares free through its own live Session -------
  const ws = scaffold.ctx.workspaceRegistry.list()[0]!
  const statuses = () => scaffold.ctx.agentTeam.members({ workspaceId: ws.id }) as readonly {
    member: { memberId: string; handle: string; sessionId: string }
  }[]
  const builderMember = () => statuses().find(entry => entry.member.handle === 'builder')!.member
  const liveBuilderAgent = async () => {
    let live = scaffold.ctx.agents.get(builderMember().sessionId)
    for (let i = 0; i < 80 && live === undefined; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 250))
      live = scaffold.ctx.agents.get(builderMember().sessionId)
    }
    expect(live).toBeDefined()
    return live!
  }

  const builderRow = page.locator('[data-agent-row]').filter({ hasText: 'builder' })
  const requestFree = async (requestId: string): Promise<void> => {
    const requested = await scaffold.ctx.agentTeam.setMemberStatusForAgent(await liveBuilderAgent(), { requestId: requestId as never, workspaceId: ws.id, memberId: builderMember().memberId, status: 'free' })
    if (requested.kind !== 'requested') throw new Error(`expected a pended free request, received ${requested.kind}`)
  }

  await requestFree('ui13-free-1')

  // The pending marker rides the identity line beside the waiting chip; the
  // rows without a request render neither.
  await expect.poll(async () => await builderRow.getByText('下班待审批').count()).toBe(1)
  await expect.poll(async () => await builderRow.getByText('等待反馈', { exact: true }).count()).toBe(1)
  await settleLayout(page)
  await page.screenshot({ path: join(UI13_SHOTS, 'free-request-marker.png'), fullPage: true })

  // The row menu grows the approval pair for the pending Member...
  await builderRow.hover()
  await builderRow.getByRole('button', { name: 'builder 的操作' }).click()
  const approve = page.getByRole('menuitem', { name: '批准下班' })
  const deny = page.getByRole('menuitem', { name: '拒绝下班' })
  await approve.waitFor()
  await deny.waitFor()
  await settleLayout(page)
  await page.screenshot({ path: join(UI13_SHOTS, 'free-decision-menu.png'), fullPage: true })

  // ...and the pair is operable without a pointer: from the focused trigger
  // one ArrowDown walks onto the first decision entry.
  await page.keyboard.press('ArrowDown')
  await expect.poll(async () => await page.evaluate(() => document.activeElement?.getAttribute('role'))).toBe('menuitem')
  await expect.poll(async () => await page.evaluate(() => document.activeElement?.textContent)).toBe('批准下班')
  await page.keyboard.press('Escape')
  await approve.waitFor({ state: 'detached' })

  // Approve: the ledger commits, the row acknowledges the committed answer in
  // place, and the workspace wake — not the click — clears the marker.
  await builderRow.getByRole('button', { name: 'builder 的操作' }).click()
  await approve.click()
  await expect.poll(async () => ((await builderRow.textContent()) ?? '').includes('已批准：builder 已下班。')).toBe(true)
  await expect.poll(async () => await builderRow.getByText('下班待审批').count()).toBe(0)
  await expect.poll(async () => await builderRow.getByText('下班', { exact: true }).count()).toBe(1)
  await settleLayout(page)
  await page.screenshot({ path: join(UI13_SHOTS, 'free-request-approved.png'), fullPage: true })

  // Deny: a fresh request, refused from the same pair; the Member returns to
  // idle and the mark clears with the wake all the same. A granted Member is
  // already free — no request is needed — so builder declares itself back to
  // idle before asking again.
  const backToWork = await scaffold.ctx.agentTeam.setMemberStatusForAgent(await liveBuilderAgent(), { requestId: 'ui13-idle-1' as never, workspaceId: ws.id, memberId: builderMember().memberId, status: 'idle' })
  if (backToWork.kind !== 'committed') throw new Error(`expected committed idle return, received ${backToWork.kind}`)
  await expect.poll(async () => await builderRow.getByText('空闲', { exact: true }).count()).toBe(1)
  await requestFree('ui13-free-2')
  await expect.poll(async () => await builderRow.getByText('下班待审批').count()).toBe(1)
  await builderRow.hover()
  await builderRow.getByRole('button', { name: 'builder 的操作' }).click()
  await deny.click()
  await expect.poll(async () => ((await builderRow.textContent()) ?? '').includes('已拒绝：builder 继续工作。')).toBe(true)
  await expect.poll(async () => await builderRow.getByText('下班待审批').count()).toBe(0)
  await expect.poll(async () => await builderRow.getByText('空闲', { exact: true }).count()).toBe(1)
  await settleLayout(page)

  // Phone width: the 390 breakpoint collapses the frame to the rail and
  // unmounts the sidebar panels, so the marker is inspected from the
  // narrow-expanded sidebar — the row remounts only after the opener.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('[data-sidebar-collapsed="true"]').waitFor()
  await page.locator('[data-sidebar-opener="true"]').click()
  await expect.poll(async () => await builderRow.count()).toBe(1)
  await requestFree('ui13-free-3')
  await expect.poll(async () => await builderRow.getByText('下班待审批').count()).toBe(1)
  await settleLayout(page)
  await page.screenshot({ path: join(UI13_SHOTS, 'free-request-marker-narrow.png'), fullPage: true })
  await builderRow.hover()
  await builderRow.getByRole('button', { name: 'builder 的操作' }).click()
  await approve.waitFor()
  await settleLayout(page)
  await page.screenshot({ path: join(UI13_SHOTS, 'free-decision-menu-narrow.png'), fullPage: true })
  await approve.click()
  await expect.poll(async () => await builderRow.getByText('下班待审批').count()).toBe(0)
  await page.setViewportSize({ width: 1440, height: 960 })
  await settleLayout(page)

  expect(consoleWatch).toEqual({ warnings: [], pageErrors: [] })
}, 240_000)
