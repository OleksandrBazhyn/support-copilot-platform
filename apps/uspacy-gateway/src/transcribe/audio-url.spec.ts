import { checkAudioUrl, InvalidAudioUrlError } from './audio-url.js';

const allowed = ['audio.example.test', 'cdn.example.test'];
const link = 'https://audio.example.test/records/fixture-1.mp3';

const failureOf = (value: unknown, hosts: readonly string[] = allowed) => {
  try {
    checkAudioUrl(value, hosts);
  } catch (error) {
    return error;
  }
  throw new Error('expected checkAudioUrl to throw');
};

describe('checkAudioUrl', () => {
  it('returns the link of an allowed host', () => {
    expect(checkAudioUrl(link, allowed)).toBe(link);
  });

  it('accepts any host from the list', () => {
    const other = 'https://cdn.example.test/a.mp3';

    expect(checkAudioUrl(other, allowed)).toBe(other);
  });

  it('normalizes the link: case of the host, the default port', () => {
    expect(checkAudioUrl('https://AUDIO.example.test:443/a.mp3', allowed)).toBe(
      'https://audio.example.test/a.mp3',
    );
  });

  it.each([
    ['another host', 'https://evil.example.test/a.mp3'],
    ['a subdomain of an allowed host', 'https://x.audio.example.test/a.mp3'],
    [
      'a host that only starts like an allowed one',
      'https://audio.example.test.evil.test/a',
    ],
    [
      'an allowed host as the user part',
      'https://audio.example.test@evil.test/a',
    ],
    [
      'an allowed host with a trailing dot',
      'https://audio.example.test./a.mp3',
    ],
    [
      'an allowed host on another port',
      'https://audio.example.test:8443/a.mp3',
    ],
    ['an IP address', 'https://127.0.0.1/a.mp3'],
  ])('rejects %s', (_, value) => {
    expect(failureOf(value)).toBeInstanceOf(InvalidAudioUrlError);
  });

  it.each([
    ['http', 'http://audio.example.test/a.mp3'],
    ['file', 'file:///etc/passwd'],
    ['a scheme-less host', 'audio.example.test/a.mp3'],
  ])('rejects %s', (_, value) => {
    expect(failureOf(value)).toBeInstanceOf(InvalidAudioUrlError);
  });

  it('rejects credentials in a link to an allowed host', () => {
    expect(
      failureOf('https://user:secret@audio.example.test/a.mp3'),
    ).toBeInstanceOf(InvalidAudioUrlError);
  });

  it.each([undefined, null, 42, {}, [], ''])(
    'rejects %j: not a string link',
    (value) => {
      expect(failureOf(value)).toBeInstanceOf(InvalidAudioUrlError);
    },
  );

  it('rejects everything when the list is empty', () => {
    expect(failureOf(link, [])).toBeInstanceOf(InvalidAudioUrlError);
  });

  it('never puts the link, a host or a password in the message', () => {
    const secret =
      'https://user:topsecret@audio.example.test/records/a.mp3?sig=abc123';

    const message = (failureOf(secret) as Error).message;

    for (const part of [
      'topsecret',
      'abc123',
      'records',
      'audio.example.test',
    ]) {
      expect(message).not.toContain(part);
    }
  });
});
