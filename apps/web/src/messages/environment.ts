import { parseMessagingServerMessage } from '@meet-sync/signaling-protocol';
import { createContext } from 'react';
import {
  adaptPeerConnection,
  adaptWebSocket,
  configuredSignalingUrl,
} from '../calls/browserEnvironment';
import { buildSignalingUrl, openTypedChannel } from '../calls/signalingChannel';
import type { MessagingEnvironment } from './types';

/** The real browser's WebSocket and WebRTC. */
export const browserMessagingEnvironment: MessagingEnvironment = {
  createPeerConnection: adaptPeerConnection,
  openSocket: (ticket) =>
    openTypedChannel(
      buildSignalingUrl({
        ticket,
        override: configuredSignalingUrl(),
        page: { protocol: window.location.protocol, host: window.location.host },
        suffix: '/messages',
      }),
      adaptWebSocket,
      parseMessagingServerMessage,
    ),
};

/** Lets tests replace the browser. */
export const MessagingEnvironmentContext = createContext<MessagingEnvironment>(
  browserMessagingEnvironment,
);
