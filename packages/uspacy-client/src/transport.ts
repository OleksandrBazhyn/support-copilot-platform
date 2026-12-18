import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

// Not `fetch`: it gives up on its own when the response headers have not come
// in 300 s (UND_ERR_HEADERS_TIMEOUT, measured in TEL-2.5), and no option of
// the global `fetch` moves that limit. Here only `signal` ends a request.

/** Answers are small JSON documents; anything bigger is not from Uspacy. */
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;

export interface HttpRequest {
  method: string;
  headers: Record<string, string>;
  body?: string;
  signal: AbortSignal;
}

export interface HttpResponse {
  status: number;
  body: string;
}

/** Rejects on a network failure, an abort, or a response that is cut short. */
export function sendHttp(url: URL, init: HttpRequest): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    const request =
      url.protocol === 'https:'
        ? httpsRequest
        : url.protocol === 'http:'
          ? httpRequest
          : undefined;
    if (!request) {
      reject(new Error(`unsupported protocol ${url.protocol}`));
      return;
    }

    const headers = { ...init.headers };
    if (init.body !== undefined) {
      headers['content-length'] = String(Buffer.byteLength(init.body));
    }

    const call = request(
      url,
      { method: init.method, headers, signal: init.signal },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_RESPONSE_BYTES) {
            call.destroy(new Error('response is too large'));
            return;
          }
          chunks.push(chunk);
        });
        response.on('error', reject);
        // a connection that closes before the end of the body
        response.on('close', () => {
          if (!response.complete) reject(new Error('response was cut short'));
        });
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    call.on('error', reject);
    call.end(init.body);
  });
}
