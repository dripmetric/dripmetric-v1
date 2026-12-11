import { describe, expect, it } from 'vitest';
import { personLinkFor, personLinkProblem } from '../person-link.js';

/** The link from a person on the map to the same person in another tool (M25). */
describe('person links', () => {
  const POSTHOG = 'https://us.posthog.com/project/12345/person/{id}';

  it('accepts an https address with {id} once', () => {
    expect(personLinkProblem(POSTHOG)).toBeNull();
    expect(personLinkProblem('https://app.example.com/users?u={id}&tab=replays')).toBeNull();
  });

  it('refuses anything else, in the founder’s words', () => {
    expect(personLinkProblem('https://us.posthog.com/project/1/person/')).toMatch(/\{id\} once/);
    expect(personLinkProblem('https://x.com/{id}/{id}')).toMatch(/\{id\} once/);
    expect(personLinkProblem('http://x.com/{id}')).toMatch(/https/);
    expect(personLinkProblem('javascript:alert(1)//{id}')).toMatch(/https/);
    expect(personLinkProblem('not a link {id}')).toMatch(/web address/);
    expect(personLinkProblem('https://me:pw@x.com/{id}')).toMatch(/password/);
    expect(personLinkProblem(`https://x.com/${'a'.repeat(300)}{id}`)).toMatch(/under 300/);
  });

  it('puts the id in, encoded, and builds nothing without a template or an id', () => {
    expect(personLinkFor(POSTHOG, 'user 7/a')).toBe(
      'https://us.posthog.com/project/12345/person/user%207%2Fa',
    );
    expect(personLinkFor(null, 'u1')).toBeNull();
    expect(personLinkFor('', 'u1')).toBeNull();
    expect(personLinkFor(POSTHOG, null)).toBeNull();
    expect(personLinkFor('http://x.com/{id}', 'u1')).toBeNull();
  });
});
