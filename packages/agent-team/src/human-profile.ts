import z from '@deepseek-ai/schemastery'
import { parse } from 'yaml'
import { bundleVersionOf, readInstalledManifest } from './installed-manifest.ts'

/**
 * Human identity profile: the one configurable display name plus the avatar
 * reference. `member:human` stays the durable identity everywhere; only the
 * handle shown in team_view, @ matching, and UI follows this profile.
 *
 * Storage split (see spec.md v1):
 * - name + avatarRef are the Team Host row's own Config, so they live in the
 *   active profile's patch document as that row's `config` and the settings
 *   service derives their form from this schema. rc.1 derives every form from
 *   a plugin's Config, so the retired `installSection` namespace — a section of
 *   its own — has no counterpart; the row id below is the settings namespace.
 * - avatar bytes live under a persistent directory below; the profile holds
 *   only the reference, never a data URL. The composer attachment cache is
 *   TTL-bound and must not hold avatar bytes.
 *
 * The legacy-section adoption below is transitional: it exists for installs
 * upgraded from a pre-rc.1 profile document, and retires — with
 * `LEGACY_HUMAN_PROFILE_SECTION`, `parseLegacyHumanProfile`, and
 * `planLegacyAdoption` — once such installs are no longer supported. Nothing
 * else in the Host reads that document.
 */

/**
 * Settings namespace of the Human profile: the Team Host row's id in
 * `cordis.patch.yml`, which is what the settings service addresses a form and a
 * write by AND the id the profile-document write patches. It is addressed by
 * this constant, never by the running Host's `ctx.fiber.entry`: a Remote call
 * runs under its caller's context, so that lookup names the RPC gateway's row.
 * `shipping.spec.ts` pins the constant to the row the composition declares.
 */
export const HUMAN_PROFILE_SETTINGS_NAMESPACE = 'wowyuarm-agent-team-host'

/** Fallback display name before any user override is stored. */
export const HUMAN_PROFILE_DEFAULT_NAME = 'human'

/** Repository home for the version footnote link. */
export const HUMAN_PROFILE_REPO_URL = 'https://github.com/grantyuan/dsh-crew'

/**
 * Bundle version shown in the settings footnote, and the current side of the
 * update check: the version of the package THIS Host runs from — the installed
 * manifest's, read once at load through `./installed-manifest.ts`, so a `link:`
 * checkout under the development profile and a registry tarball under stable
 * each state their own truth. It is not a hand-maintained string: the 0.1.14
 * bundle shipped with `0.1.13` written in it, which made the footnote name the
 * previous release and the update check offer the release the user already had.
 *
 * An unreadable or malformed manifest degrades to `'unknown'`: the Remote's
 * `version: string` contract holds and the update comparison simply compares
 * nothing. The footnote is informational only and never gates behavior.
 */
export const HUMAN_PROFILE_VERSION = bundleVersionOf(readInstalledManifest())

/**
 * Schemastery schema of the Human profile: the Team Host row's Config. Both
 * profile fields are volatile, which is what lets an edit reach the running
 * Host without remounting it — and what makes the settings service derive a
 * form from this schema at all.
 */
export const HUMAN_PROFILE_SETTINGS_SCHEMA = z.object({
  name: z.string().default(HUMAN_PROFILE_DEFAULT_NAME).volatile(),
  // Schemastery fields are optional unless `.required()`: a missing avatarRef
  // simply resolves absent, which the profile reads as "no custom avatar".
  avatarRef: z.string().volatile(),
  /**
   * Not a profile field: the directory holding the shared SQLite ledger file,
   * where the Host claims its single-writer lock (see ledger-fence.ts).
   * Composition input shipped on the Host row beside the SQLite route; a Host
   * that was never told it (test harnesses, non-file media) simply runs
   * unfenced. Static by design — the medium's location is fixed at boot.
   * The row is presentation-owned (`auto: false`), so this field never
   * renders as a settings control.
   */
  ledgerDirectory: z.string(),
  /**
   * The external-agent HTTP gateway controls (see external-api.ts). Volatile
   * like the profile fields, so they render as real settings controls and an
   * edit reaches the running Host through the loader's volatile-update: the
   * Host reconciles the listener live — enable starts it, disable stops it,
   * and a port or token edit retunes it without a remount. An enabled gateway
   * with no token never serves: the reconcile warns and leaves it off.
   */
  externalApiEnabled: z.boolean().default(false).volatile(),
  externalApiPort: z.number().default(43110).volatile(),
  externalApiToken: z.string().volatile(),
  /**
   * Bind address for the gateway listener. Empty or absent keeps the
   * loopback-only default (`127.0.0.1`); a literal address (e.g. `0.0.0.0` or
   * a LAN IP) exposes the port beyond this machine, which makes the boot
   * secret and the per-Member tokens the only protection on that network —
   * the settings page states that exposure and the Host log warns. An
   * unresolvable address fails the listener start and the gateway stays off,
   * like any other bind failure.
   */
  externalApiBind: z.string().volatile(),
  /**
   * The deployment-wide Decision-model configurations, as a JSON array of
   * {@link AgentTeamDecisionModelProfile} — each a Human-given name plus its
   * ordered routes (primary first, failover candidates behind). Managed by the
   * standalone Decision-models settings page through the
   * `setDecisionModelProfiles` remote, which validates and rewrites the whole
   * list in one commit. Empty or absent means no configurations exist yet and
   * `team_decide` resolves each caller's own selected configuration before
   * falling back to the caller's own model route.
   */
  decisionModelProfiles: z.string().volatile(),
  /**
   * The id of the default Decision-model configuration `team_decide` falls
   * back to when the calling Member names none. Empty or absent means no
   * deployment-wide default: the tool resolves the Member's own selected
   * configuration, then the Member's own current model route.
   */
  decisionModelDefaultProfileId: z.string().volatile(),
  /**
   * The global forced-compaction force ratio: the share of an Agent's routed
   * model's context window that, once reached, forces one proactive reduction
   * keeping the most recent requests verbatim. Volatile like the gateway
   * fields, so an edit reaches the running Host live. A value outside (0, 1]
   * disables the force tier; the Agent then manages its own context as before.
   */
  forcedCompactionRatio: z.number().default(0.95).volatile(),
  /**
   * The global compaction hint ratio: the share of the routed window that,
   * once reached, starts advisoring each step with the injected compaction
   * hint — the hint tier of the staged pressure strategy. Volatile like the
   * force ratio; a value outside (0, 1] disables the hint tier.
   */
  compactionHintRatio: z.number().default(0.8).volatile(),
})

/** Normalize one candidate display name the way Member handles normalize. */
export function normalizeHumanName(raw: string): string {
  return raw.normalize('NFKC').trim()
}

/**
 * Validate one candidate display name with the same floor as Member handles:
 * non-empty after trim. Uniqueness against live Members is checked by the
 * Host (which owns the ledger), not here, so this stays a pure function.
 */
export function assertValidHumanName(raw: string): string {
  const name = normalizeHumanName(raw)
  if (name === '') throw new Error('human name must not be empty')
  return name
}

/**
 * The retired settings section this profile's facts lived in before rc.1.
 * rc.1 derives every settings form from a plugin's Config, and its legacy
 * `settings.yaml` importer maps a section to a composition entry id through a
 * closed built-in list — this third-party section matches nothing there, so
 * the import rejects it and the values survive only in the renamed document.
 * This Host owns the section, so adopting what is left belongs here.
 */
export const LEGACY_HUMAN_PROFILE_SECTION = 'agent-team-human'

/** Fields recoverable from the legacy section; either may be absent. */
export interface LegacyHumanProfileFields {
  readonly name?: string
  readonly avatarRef?: string
}

/**
 * Read the legacy section out of one legacy settings document. An
 * unparsable document or a missing section means "nothing to adopt" rather
 * than an error — the file is retired input, not an authority — and each
 * field is validated independently so one bad field never costs the other.
 */
export function parseLegacyHumanProfile(yamlText: string): LegacyHumanProfileFields | undefined {
  let document: unknown
  try {
    document = parse(yamlText)
  } catch {
    return undefined
  }
  if (typeof document !== 'object' || document === null) return undefined
  const section = (document as Record<string, unknown>)[LEGACY_HUMAN_PROFILE_SECTION]
  if (typeof section !== 'object' || section === null) return undefined
  const fields = section as Record<string, unknown>
  let name: string | undefined
  if (typeof fields.name === 'string') {
    try {
      name = assertValidHumanName(fields.name)
    } catch {
      name = undefined
    }
  }
  const avatarRef = typeof fields.avatarRef === 'string' && fields.avatarRef.trim() !== ''
    ? fields.avatarRef.trim()
    : undefined
  if (name === undefined && avatarRef === undefined) return undefined
  return { ...(name === undefined ? {} : { name }), ...(avatarRef === undefined ? {} : { avatarRef }) }
}

/**
 * Decide what adoption may write: nothing unless the stored profile is still
 * the pristine default, so a value the Human re-entered after the upgrade
 * always wins, and never the legacy default name itself. The current profile
 * carries explicit `undefined` on `avatarRef` — the Host getter spreads the
 * live Config read — and that shape does not satisfy the optional-property
 * form under exactOptionalPropertyTypes; taking it directly keeps the Host
 * call cast-free. The returned fields are exactly the ops the profile page
 * would have written; byte existence for `avatarRef` is the caller's I/O and
 * must already hold.
 */
export function planLegacyAdoption(
  current: { readonly name: string; readonly avatarRef?: string | undefined },
  legacy: LegacyHumanProfileFields,
): { readonly name?: string; readonly avatarRef?: string } | undefined {
  if (current.name !== HUMAN_PROFILE_DEFAULT_NAME || current.avatarRef !== undefined) return undefined
  const name = legacy.name !== undefined && legacy.name !== HUMAN_PROFILE_DEFAULT_NAME ? legacy.name : undefined
  const avatarRef = legacy.avatarRef
  if (name === undefined && avatarRef === undefined) return undefined
  return { ...(name === undefined ? {} : { name }), ...(avatarRef === undefined ? {} : { avatarRef }) }
}
