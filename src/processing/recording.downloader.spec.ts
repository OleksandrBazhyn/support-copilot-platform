import { RecordingDownloader } from './recording.downloader.js';

describe('RecordingDownloader', () => {
  const downloader = new RecordingDownloader();
  const fetchMock = vi.fn();

  beforeEach(() => vi.stubGlobal('fetch', fetchMock));
  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  it.each([
    undefined,
    'not a url',
    'http://api.unitalk.cloud/a',
    'https://example.com/a',
    'https://api.unitalk.cloud.example.com/a',
    'https://api.unitalk.cloud:8443/a',
  ])('never requests %s', async (link) => {
    await expect(downloader.download(link)).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns the audio and refuses redirects', async () => {
    fetchMock.mockResolvedValue(new Response('audio'));

    const audio = await downloader.download('https://api.unitalk.cloud/a');

    expect(audio.toString()).toBe('audio');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: 'error' });
  });

  it('reports the HTTP status without the link', async () => {
    fetchMock.mockResolvedValue(new Response('no', { status: 404 }));

    await expect(
      downloader.download('https://api.unitalk.cloud/secret'),
    ).rejects.toThrow(/^recording download: HTTP 404$/);
  });
});
