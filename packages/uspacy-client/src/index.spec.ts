import { PACKAGE_NAME } from './index.js';

describe('uspacy-client', () => {
  it('exposes the package entry point', () => {
    expect(PACKAGE_NAME).toBe('@support-copilot/uspacy-client');
  });
});
