/**
 * A link from a person on the map to the same person in the founder's other tool
 * (M25): "they collect, we connect". PostHog's session replays, a DataFast profile,
 * a support inbox — whichever tool knows people by the founder's own user id.
 *
 * The founder pastes the address of any one person in that tool and puts `{id}` where
 * the id goes, so nothing here has to know any tool's URL scheme (PostHog does not
 * document its person-page address). The link carries the user id, which is identity,
 * so it is only ever built on a project that may reveal identity; the person page asks
 * the serializer, not the plan.
 */

export const PERSON_LINK_PLACEHOLDER = '{id}';
export const PERSON_LINK_MAX_LENGTH = 300;

/** Why a template is refused, in the founder's words, or null when it is fine. */
export function personLinkProblem(template: string): string | null {
  const trimmed = template.trim();
  if (trimmed.length > PERSON_LINK_MAX_LENGTH) {
    return `Keep the link under ${PERSON_LINK_MAX_LENGTH} characters.`;
  }
  if (trimmed.split(PERSON_LINK_PLACEHOLDER).length !== 2) {
    return 'Put {id} once, where the person’s id goes.';
  }
  let url: URL;
  try {
    url = new URL(trimmed.replace(PERSON_LINK_PLACEHOLDER, 'x'));
  } catch {
    return 'That is not a web address. Paste the full address, starting with https://.';
  }
  if (url.protocol !== 'https:') return 'Use an https:// address.';
  if (url.username !== '' || url.password !== '') {
    return 'Leave any name or password out of the address.';
  }
  return null;
}

/** The link for one person, or null when there is no template, no id, or a bad template. */
export function personLinkFor(template: string | null, userId: string | null): string | null {
  if (template === null || template.trim() === '' || userId === null || userId === '') return null;
  if (personLinkProblem(template) !== null) return null;
  return template.trim().replace(PERSON_LINK_PLACEHOLDER, encodeURIComponent(userId));
}
