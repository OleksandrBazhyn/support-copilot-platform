import { ProcessingError } from './processing.errors.js';
import { recordingUrl } from './recording-url.js';

describe('recordingUrl', () => {
  it('returns the normalized link of the allowed host', () => {
    expect(recordingUrl('https://API.unitalk.cloud/a?x=1')).toBe(
      'https://api.unitalk.cloud/a?x=1',
    );
  });

  it.each([undefined, null, 42, {}, '', 'not a url'])(
    'rejects %j as no link',
    (link) => {
      expect(() => recordingUrl(link)).toThrow(
        new ProcessingError('no recording link'),
      );
    },
  );

  it.each([
    'http://api.unitalk.cloud/a',
    'https://example.com/a',
    'https://api.unitalk.cloud.example.com/a',
    'https://example.com/api.unitalk.cloud',
    'https://api.unitalk.cloud@example.com/a',
    'https://api.unitalk.cloud:8443/a',
  ])('rejects %s as an unexpected host', (link) => {
    expect(() => recordingUrl(link)).toThrow(
      new ProcessingError('recording link points to an unexpected host'),
    );
  });

  it('rejects a link with a user name or password', () => {
    expect(() => recordingUrl('https://user:pass@api.unitalk.cloud/a')).toThrow(
      new ProcessingError('recording link must not hold credentials'),
    );
  });

  it('keeps the link out of the error text', () => {
    const link = 'https://example.com/secret-recording';

    const error = (() => {
      try {
        recordingUrl(link);
      } catch (e) {
        return e as Error;
      }
    })();

    expect(error).toBeInstanceOf(ProcessingError);
    expect(error?.message).not.toContain('secret-recording');
  });
});
