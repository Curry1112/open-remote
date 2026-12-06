/// <reference types="vite/client" />

import type { DesktopApi } from '@open-remote/core';

declare global {
  interface Window {
    openRemote: DesktopApi;
  }
}
