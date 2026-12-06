import { act, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PEER_A, PEER_B, SELF, createFakeEnvironment, peer } from '../test/callFakes';
import { apiError, reply, sequence, type Handler } from '../test/fakeApi';
import { GUEST, HOST, days, hours, inFuture, invitee, meeting } from '../test/meetingFixtures';
import { ANA, renderApp, signedInApi } from '../test/render';

const BLOCKS = 'GET /api/v1/blocks';
const blocked = (person: { id: string; displayName: string }) => ({
  ...person,
  blockedAt: '2026-11-30T15:00:00.000Z',
});

/** A meeting Ana is invited to, hosted by Hana, with Gus also invited. */
const shared = (overrides = {}) =>
  meeting({
    id: 'm1',
    title: 'Planning',
    startsAt: inFuture(days(2)),
    role: 'invitee',
    host: HOST,
    invitees: [invitee(GUEST), invitee({ id: ANA.id, displayName: ANA.displayName })],
    ...overrides,
  });

function openMeeting(routes: Record<string, Handler> = {}, language: 'en' | 'es' = 'en') {
  return renderApp({
    api: signedInApi(ANA, {
      'GET /api/v1/meetings/m1': () => reply(200, shared()),
      [BLOCKS]: () => reply(200, { items: [] }),
      ...routes,
    }),
    route: '/meetings/m1',
    language,
  });
}

describe('blocking from the meeting details', () => {
  it('offers Block for the host and the other invitees, never for oneself', async () => {
    openMeeting();
    await screen.findByRole('heading', { name: 'Planning', level: 1 });
    expect(await screen.findByRole('button', { name: 'Block Hana Host' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Block Gus Guest' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: `Block ${ANA.displayName}` })).toBeNull();
  });

  it('asks first, saying the person is not told, then blocks and offers Unblock', async () => {
    const { api, user } = openMeeting({
      [BLOCKS]: sequence(reply(200, { items: [] }), reply(200, { items: [blocked(GUEST)] })),
      [`PUT /api/v1/blocks/${GUEST.id}`]: () => reply(204),
    });
    await user.click(await screen.findByRole('button', { name: 'Block Gus Guest' }));
    const panel = screen
      .getByRole('heading', { name: 'Block Gus Guest?' })
      .closest('section, div')!;
    expect(panel.textContent).toContain('They are not told');
    expect(api.calls.some((call) => call.method === 'PUT')).toBe(false); // nothing until confirmed

    await user.click(screen.getByRole('button', { name: 'Block' }));
    expect(await screen.findByRole('button', { name: 'Unblock Gus Guest' })).toBeTruthy();
    expect(api.calls.filter((call) => call.method === 'PUT').map((call) => call.path)).toEqual([
      `/api/v1/blocks/${GUEST.id}`,
    ]);
  });

  it('can be cancelled without blocking', async () => {
    const { api, user } = openMeeting();
    await user.click(await screen.findByRole('button', { name: 'Block Hana Host' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('heading', { name: 'Block Hana Host?' })).toBeNull();
    expect(api.calls.some((call) => call.method === 'PUT')).toBe(false);
  });

  it('unblocks someone already blocked', async () => {
    const { api, user } = openMeeting({
      [BLOCKS]: sequence(reply(200, { items: [blocked(HOST)] }), reply(200, { items: [] })),
      [`DELETE /api/v1/blocks/${HOST.id}`]: () => reply(204),
    });
    await user.click(await screen.findByRole('button', { name: 'Unblock Hana Host' }));
    expect(await screen.findByRole('button', { name: 'Block Hana Host' })).toBeTruthy();
    expect(api.calls.some((call) => call.method === 'DELETE')).toBe(true);
  });

  it('explains a failure inside the confirmation', async () => {
    const { user } = openMeeting({
      [`PUT /api/v1/blocks/${GUEST.id}`]: () => apiError(429, 'rate_limited'),
    });
    await user.click(await screen.findByRole('button', { name: 'Block Gus Guest' }));
    await user.click(screen.getByRole('button', { name: 'Block' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Block Gus Guest?' })).toBeTruthy();
  });

  it('is in Spanish too', async () => {
    openMeeting({}, 'es');
    expect(await screen.findByRole('button', { name: 'Bloquear a Hana Host' })).toBeTruthy();
  });
});

describe('the Blocked people page', () => {
  const open = (routes: Record<string, Handler>, language: 'en' | 'es' = 'en') =>
    renderApp({ api: signedInApi(ANA, routes), route: '/blocked', language });

  it('is linked from the header', async () => {
    renderApp({ api: signedInApi(ANA) });
    const link = await screen.findByRole('link', { name: 'Blocked people' });
    expect(link.getAttribute('href')).toBe('/blocked');
  });

  it('lists the people blocked, says they are not told, and unblocks', async () => {
    const { api, user } = open({
      [BLOCKS]: sequence(reply(200, { items: [blocked(GUEST)] }), reply(200, { items: [] })),
      [`DELETE /api/v1/blocks/${GUEST.id}`]: () => reply(204),
    });
    expect(await screen.findByRole('heading', { name: 'Blocked people', level: 1 })).toBeTruthy();
    expect(document.body.textContent).toContain('They are not told');
    const list = await screen.findByRole('list');
    expect(within(list).getByText('Gus Guest')).toBeTruthy();
    expect(within(list).getByText(/^Blocked on /)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Unblock Gus Guest' }));
    expect(await screen.findByText('You have not blocked anyone.')).toBeTruthy();
    expect(screen.getByText('Gus Guest is unblocked.')).toBeTruthy();
    expect(api.calls.some((call) => call.method === 'DELETE')).toBe(true);
  });

  it('says when nobody is blocked, and offers to retry a failed load', async () => {
    open({ [BLOCKS]: () => reply(200, { items: [] }) });
    expect(await screen.findByText('You have not blocked anyone.')).toBeTruthy();

    const failing = open({ [BLOCKS]: () => apiError(500, 'internal_error') });
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
    failing.unmount();
  });

  it('is in Spanish too', async () => {
    open({ [BLOCKS]: () => reply(200, { items: [] }) }, 'es');
    expect(
      await screen.findByRole('heading', { name: 'Personas bloqueadas', level: 1 }),
    ).toBeTruthy();
    expect(await screen.findByText('No bloqueaste a nadie.')).toBeTruthy();
  });
});

describe('blocking from a call tile', () => {
  async function inCall() {
    const environment = createFakeEnvironment();
    const view = renderApp({
      api: signedInApi(ANA, {
        'GET /api/v1/meetings/m1': () =>
          reply(200, shared({ startsAt: inFuture(-hours(0.1)), durationMinutes: 60 })),
        'POST /api/v1/ws-tickets': () => reply(201, { ticket: 't', expiresInSeconds: 30 }),
        'GET /api/v1/ice-servers': () => reply(200, { iceServers: [] }),
      }),
      route: '/meetings/m1/call',
      callEnvironment: environment,
    });
    await view.user.click(
      await screen.findByRole('button', { name: 'Join with camera and microphone' }),
    );
    await waitFor(() => expect(environment.channel.sent.length).toBe(1));
    await act(async () =>
      environment.channel.emit({
        type: 'joined',
        selfId: SELF,
        peers: [peer(PEER_A, 'Hana Host'), peer(PEER_B, 'Gus Guest')],
      }),
    );
    await screen.findByRole('group', { name: 'Call controls' });
    for (const connection of environment.connections) connection.chat.open();
    return { ...view, environment };
  }

  it('confirms, explaining only chat is hidden, then asks the server to block', async () => {
    const { environment, user } = await inCall();
    await user.click(screen.getByRole('button', { name: 'Block Gus Guest' }));
    expect(document.body.textContent).toContain('only their chat is hidden');
    await user.click(screen.getByRole('button', { name: 'Block' }));
    expect(environment.channel.sentOfType('set-block')).toEqual([
      { type: 'set-block', peerId: PEER_B, blocked: true },
    ]);
  });

  it('marks the tile and hides the chat once the server confirms, and unblocks', async () => {
    const { environment, user } = await inCall();
    await act(async () =>
      environment.connections[1]!.chat.receive(JSON.stringify({ type: 'chat', text: 'from Gus' })),
    );
    expect(screen.getByRole('log', { name: 'Messages' }).textContent).toContain('from Gus');

    await act(async () =>
      environment.channel.emit({ type: 'peer-block-state', peerId: PEER_B, blockedByYou: true }),
    );
    const tiles = within(screen.getByRole('list', { name: 'Participants' })).getAllByRole(
      'listitem',
    );
    expect(tiles[2]!.textContent).toContain('Blocked');
    expect(screen.getByRole('log', { name: 'Messages' }).textContent).not.toContain('from Gus');

    await user.click(screen.getByRole('button', { name: 'Unblock Gus Guest' }));
    expect(environment.channel.sentOfType('set-block').at(-1)).toEqual({
      type: 'set-block',
      peerId: PEER_B,
      blocked: false,
    });
  });
});
