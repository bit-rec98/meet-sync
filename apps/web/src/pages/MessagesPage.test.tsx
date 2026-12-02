import type { MessagingClientMessage, MessagingServerMessage } from '@meet-sync/signaling-protocol';
import { act, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { MessagingChannel, MessagingEnvironment } from '../messages/types';
import { FakePeerConnection } from '../test/callFakes';
import { apiError, reply, sequence, type Handler } from '../test/fakeApi';
import { HOST, days, inFuture, meeting } from '../test/meetingFixtures';
import { ANA, anonymousApi, renderApp, signedInApi } from '../test/render';

const BEN = { id: '8a1d2c3e-4b5f-4a6b-8c7d-9e0f1a2b3c4d', displayName: 'Ben Brown' };
const TALK = '3f0e4b1c-6a52-4a67-9d5e-1f2a3b4c5d6e';
const MSG = 'a1b2c3d4-0000-4000-8000-000000000001';
const LIST = 'GET /api/v1/message-requests';
const at = { requestedAt: '2026-12-01T10:00:00.000Z' };
const requests = (overrides = {}) =>
  reply(200, { incoming: [], outgoing: [], contacts: [], ...overrides });
const asked = requests({ incoming: [{ ...BEN, ...at, sharedMeetings: ['Planning', 'Retro'] }] });
const friends = requests({ contacts: [BEN] });

function fakeMessaging() {
  const sent: MessagingClientMessage[] = [];
  const connections: FakePeerConnection[] = [];
  const channels: (MessagingChannel & { closed: boolean })[] = [];
  const environment: MessagingEnvironment = {
    async openSocket() {
      const channel = {
        closed: false,
        send: (message: MessagingClientMessage) => void sent.push(message),
        close: () => void (channel.closed = true),
        onMessage: null,
        onClose: null,
      };
      channels.push(channel);
      return channel;
    },
    createPeerConnection(configuration) {
      const pc = new FakePeerConnection(configuration, connections.length);
      connections.push(pc);
      return pc;
    },
  };
  const emit = (message: MessagingServerMessage) =>
    act(async () => channels.at(-1)?.onMessage?.(message));
  return { environment, sent, connections, channels, emit };
}

function open(
  routes: Record<string, Handler> = {},
  options: { route?: string; language?: 'en' | 'es'; strict?: boolean } = {},
) {
  const messaging = fakeMessaging();
  const view = renderApp({
    api: signedInApi(ANA, {
      'GET /api/v1/blocks': () => reply(200, { items: [] }),
      'GET /api/v1/ice-servers': () => reply(200, { iceServers: [] }),
      ...routes,
    }),
    route: '/messages',
    messagingEnvironment: messaging.environment,
    ...options,
  });
  return { ...view, messaging };
}
const methods = (api: { calls: { method: string; path: string }[] }) =>
  api.calls.map((call) => `${call.method} ${call.path}`);

describe('requests', () => {
  it('shows who asks, the shared meetings and the IP address note, and accepts', async () => {
    const { api, user } = open({
      [LIST]: sequence(asked, asked, friends),
      [`POST /api/v1/message-requests/${BEN.id}/accept`]: () => reply(204),
    });
    expect(await screen.findByText('Meetings together: Planning, Retro')).toBeTruthy();
    expect(document.body.textContent).toContain('IP address');
    expect(await screen.findByRole('link', { name: 'Messages (1)' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Accept Ben Brown' }));
    expect(await screen.findByRole('link', { name: 'Ben Brown' })).toBeTruthy();
    expect(methods(api)).toContain(`POST /api/v1/message-requests/${BEN.id}/accept`);
    expect(screen.getByRole('link', { name: 'Messages' })).toBeTruthy();
  });

  it('declines', async () => {
    const { api, user } = open({
      [LIST]: sequence(asked, asked, requests()),
      [`POST /api/v1/message-requests/${BEN.id}/decline`]: () => reply(204),
    });
    await user.click(await screen.findByRole('button', { name: 'Decline Ben Brown' }));
    await waitFor(() => expect(screen.queryByText('Ben Brown')).toBeNull());
    expect(methods(api)).toContain(`POST /api/v1/message-requests/${BEN.id}/decline`);
  });

  it('explains a failure and keeps the request', async () => {
    const { user } = open({
      [LIST]: () => asked,
      [`POST /api/v1/message-requests/${BEN.id}/accept`]: () => apiError(409, 'invalid_state'),
    });
    await user.click(await screen.findByRole('button', { name: 'Accept Ben Brown' }));
    expect((await screen.findByRole('alert')).textContent).toContain('no longer possible');
    expect(screen.getByRole('button', { name: 'Accept Ben Brown' })).toBeTruthy();
  });

  it('loads again when the server says something changed', async () => {
    const { messaging } = open({ [LIST]: sequence(requests(), requests(), asked) });
    await screen.findByText(/No contacts yet/);
    await messaging.emit({ type: 'requests-changed' });
    expect(await screen.findByRole('button', { name: 'Accept Ben Brown' })).toBeTruthy();
  });

  it('lists the ones sent, and can retry a failed load', async () => {
    const { user } = open({
      [LIST]: sequence(
        apiError(500, 'internal_error'),
        apiError(500, 'internal_error'),
        requests({ outgoing: [{ ...BEN, ...at }] }),
      ),
    });
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    const section = await screen.findByRole('region', { name: 'Requests you sent' });
    expect(within(section).getByText('Ben Brown')).toBeTruthy();
  });
});

describe('a conversation', () => {
  async function talking() {
    const context = open({ [LIST]: () => friends }, { route: `/messages/${BEN.id}` });
    await screen.findByRole('log', { name: 'Messages with Ben Brown' });
    await context.messaging.emit({
      type: 'opened',
      conversation: TALK,
      userId: BEN.id,
      initiator: true,
    });
    await waitFor(() => expect(context.messaging.connections).toHaveLength(1));
    await act(async () => context.messaging.connections[0]!.chat.open());
    return { ...context, chat: context.messaging.connections[0]!.chat };
  }
  const log = () => screen.getByRole('log').textContent;

  it('sends, shows the delivery, and never gives the text to the server', async () => {
    const { user, chat, api, messaging } = await talking();
    expect(document.body.textContent).toContain('Messages are not saved');
    await user.type(screen.getByLabelText('Message'), 'private words{Enter}');
    expect(log()).toContain('Sending…');
    const message = JSON.parse(chat.sent.at(-1)!) as { id: string; text: string };
    expect(message.text).toBe('private words');
    await act(async () => chat.receive(JSON.stringify({ type: 'received', id: message.id })));
    expect(log()).toContain('Delivered');
    expect(JSON.stringify([api.calls, messaging.sent])).not.toContain('private words');
    expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('');
  });

  it('shows what arrives as plain text', async () => {
    const { chat } = await talking();
    await act(async () =>
      chat.receive(JSON.stringify({ type: 'message', id: MSG, text: '<b>hi</b>' })),
    );
    expect(log()).toContain('<b>hi</b>');
    expect(screen.getByRole('log').querySelector('b')).toBeNull();
    expect(screen.getByRole('link', { name: 'Messages' })).toBeTruthy(); // read: not counted
  });

  it('says "Not delivered" and can try again', async () => {
    const { user, messaging, chat } = await talking();
    await user.type(screen.getByLabelText('Message'), 'hello{Enter}');
    await messaging.emit({ type: 'closed', conversation: TALK });
    expect(log()).toContain('Not delivered');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(log()).toContain('Sending…');
    expect(messaging.sent.at(-1)).toEqual({ type: 'open', userId: BEN.id });
    expect(chat.closed).toBe(true);
  });

  it('tells the other person while writing, and shows when they write', async () => {
    const { user, chat } = await talking();
    await user.type(screen.getByLabelText('Message'), '  ');
    expect(chat.sent).toEqual([]);
    await user.type(screen.getByLabelText('Message'), 'secret draft');
    expect(chat.sent).toEqual(['{"type":"typing"}']);
    await act(async () => chat.receive('{"type":"typing"}'));
    expect(screen.getByText('Ben Brown is writing…')).toBeTruthy();
    await act(async () => chat.receive(JSON.stringify({ type: 'message', id: MSG, text: 'done' })));
    expect(screen.queryByText('Ben Brown is writing…')).toBeNull();
  });

  it('offers the way back to the meetings', async () => {
    const { user } = await talking();
    await user.click(screen.getByRole('link', { name: 'Back to meetings' }));
    expect(await screen.findByRole('heading', { name: 'Meetings', level: 1 })).toBeTruthy();
  });

  it('explains an empty message', async () => {
    const { user, chat } = await talking();
    await user.type(screen.getByLabelText('Message'), '  {Enter}');
    expect(screen.getByText('Write a message of up to 2000 characters.')).toBeTruthy();
    expect(chat.sent).toEqual([]);
  });

  it('counts messages that arrive while on another page', async () => {
    const { messaging, user } = open({ [LIST]: () => friends }, { route: '/' });
    await screen.findByRole('link', { name: 'Messages' });
    await messaging.emit({
      type: 'opened',
      conversation: TALK,
      userId: BEN.id,
      initiator: false,
    });
    await waitFor(() => expect(messaging.connections).toHaveLength(1));
    await act(async () => {
      messaging.connections[0]!.chat.open();
      messaging.connections[0]!.chat.receive(
        JSON.stringify({ type: 'message', id: MSG, text: 'are you there?' }),
      );
    });
    await user.click(await screen.findByRole('link', { name: 'Messages (1)' }));
    await user.click(await screen.findByRole('link', { name: 'Ben Brown (1 new message)' }));
    expect(log()).toContain('are you there?');
    expect(screen.getByRole('link', { name: 'Messages' })).toBeTruthy();
  });

  it('cannot write to someone blocked, or to someone who is not a contact', async () => {
    const blocked = open(
      {
        [LIST]: () => friends,
        'GET /api/v1/blocks': () => reply(200, { items: [{ ...BEN, blockedAt: at.requestedAt }] }),
      },
      { route: `/messages/${BEN.id}` },
    );
    expect(await screen.findByText('You blocked this person. Unblock them to write.')).toBeTruthy();
    expect(screen.queryByLabelText('Message')).toBeNull();
    blocked.unmount();

    open({ [LIST]: () => requests() }, { route: `/messages/${BEN.id}` });
    expect(await screen.findByText('You cannot message this person yet.')).toBeTruthy();
  });
});

describe('the connection', () => {
  it('says when another tab took over, and can take it back', async () => {
    const { messaging, user } = open();
    await waitFor(() => expect(messaging.channels).toHaveLength(1));
    await messaging.emit({ type: 'bye', reason: 'replaced' });
    await user.click(await screen.findByRole('button', { name: 'Use here' }));
    await waitFor(() => expect(messaging.channels).toHaveLength(2));
    await waitFor(() => expect(screen.queryByText(/another tab/)).toBeNull());
  });

  it('closes when logging out', async () => {
    const { messaging, user } = open({ 'POST /api/v1/auth/logout': () => reply(204) });
    await waitFor(() => expect(messaging.channels).toHaveLength(1));
    await user.click(screen.getByRole('button', { name: 'Log out' }));
    await waitFor(() => expect(messaging.channels[0]!.closed).toBe(true));
  });

  it('is not opened when nobody is signed in, and once under StrictMode', async () => {
    const messaging = fakeMessaging();
    const view = renderApp({
      api: anonymousApi(),
      route: '/login',
      messagingEnvironment: messaging.environment,
    });
    await screen.findByRole('heading', { name: 'Log in' });
    expect(messaging.channels).toHaveLength(0);
    view.unmount();

    const strict = open({}, { strict: true });
    await screen.findByText(/No contacts yet/);
    await waitFor(() => expect(strict.messaging.channels.filter((c) => !c.closed)).toHaveLength(1));
  });
});

describe('the Message button on a meeting', () => {
  const onMeeting = (routes: Record<string, Handler> = {}, language: 'en' | 'es' = 'en') =>
    open(
      {
        'GET /api/v1/meetings/m1': () =>
          reply(
            200,
            meeting({
              id: 'm1',
              startsAt: inFuture(days(1)),
              role: 'invitee',
              host: HOST,
              invitees: [BEN, { id: ANA.id, displayName: ANA.displayName }],
            }),
          ),
        ...routes,
      },
      { route: '/meetings/m1', language },
    );

  it('asks only after confirming, with the IP address note, and not for oneself', async () => {
    const { api, user } = onMeeting({
      [LIST]: sequence(requests(), requests(), requests({ outgoing: [{ ...BEN, ...at }] })),
      [`PUT /api/v1/message-requests/${BEN.id}`]: () => reply(200, { status: 'pending' }),
    });
    await user.click(await screen.findByRole('button', { name: 'Message Ben Brown' }));
    expect(screen.queryByRole('button', { name: `Message ${ANA.displayName}` })).toBeNull();
    const panel = screen.getByRole('region', { name: 'Ask to message Ben Brown?' });
    expect(panel.textContent).toContain('IP address');
    expect(methods(api).some((call) => call.startsWith('PUT'))).toBe(false);
    await user.click(within(panel).getByRole('button', { name: 'Send request' }));
    expect(await screen.findByText('Message request sent')).toBeTruthy();
  });

  it('explains the limit of waiting requests', async () => {
    const { user } = onMeeting({
      [`PUT /api/v1/message-requests/${BEN.id}`]: () => apiError(409, 'request_limit_reached'),
    });
    await user.click(await screen.findByRole('button', { name: 'Message Ben Brown' }));
    await user.click(screen.getByRole('button', { name: 'Send request' }));
    expect((await screen.findByRole('alert')).textContent).toContain('20 requests');
  });

  it('leads to the conversation with a contact, or to their request', async () => {
    const contact = onMeeting({ [LIST]: () => friends });
    const link = await screen.findByRole('link', { name: 'Message Ben Brown' });
    expect(link.getAttribute('href')).toBe(`/messages/${BEN.id}`);
    contact.unmount();
    onMeeting({ [LIST]: () => asked });
    const answer = await screen.findByRole('link', { name: /Answer the message request from Ben/ });
    expect(answer.getAttribute('href')).toBe('/messages');
  });

  it('is in Spanish too, like the page', async () => {
    const view = onMeeting({}, 'es');
    expect(await screen.findByRole('button', { name: 'Enviar mensaje a Ben Brown' })).toBeTruthy();
    view.unmount();
    open({ [LIST]: () => asked }, { language: 'es' });
    expect(await screen.findByRole('button', { name: 'Aceptar a Ben Brown' })).toBeTruthy();
  });
});
