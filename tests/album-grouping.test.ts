import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import type {MessageInfo} from '../src/api/types.ts';
import {albumCaptions, groupAlbumItems} from '../src/features/chat/album-grouping.ts';
import type {TimelineItem} from '../src/features/chat/message-timeline.ts';

const BASE_MS = Date.parse('2026-12-22T10:00:00.000Z');
const SENDER = '61400123457@s.whatsapp.net';
const OTHER_SENDER = '61400123458@s.whatsapp.net';

function message(id: string, offsetSeconds: number, overrides: Partial<MessageInfo> = {}): MessageInfo {
  return {
    id,
    chat_jid: '61400123457@s.whatsapp.net',
    sender_jid: SENDER,
    content: '',
    timestamp: new Date(BASE_MS + offsetSeconds * 1000).toISOString(),
    is_from_me: false,
    media_type: 'image',
    filename: `${id}.jpg`,
    url: '',
    file_length: 1000,
    ...overrides,
  };
}

function item(msg: MessageInfo): TimelineItem {
  return {
    kind: 'message',
    key: `msg:${msg.id}`,
    timestamp: msg.timestamp,
    timestampMs: Date.parse(msg.timestamp),
    message: msg,
  };
}

function images(count: number, startOffsetSeconds = 0, stepSeconds = 5): TimelineItem[] {
  return Array.from({length: count}, (_, index) =>
    item(message(`img-${index}`, startOffsetSeconds + index * stepSeconds)),
  );
}

function kinds(items: TimelineItem[]): string[] {
  return items.map((entry) => entry.kind);
}

function albumAt(items: TimelineItem[], index: number) {
  const entry = items[index];
  assert.equal(entry.kind, 'album');
  if (entry.kind !== 'album') throw new Error('unreachable');
  return entry;
}

describe('album grouping', () => {
  it('leaves a single image as an ordinary bubble', () => {
    const result = groupAlbumItems(images(1));
    assert.deepEqual(kinds(result), ['message']);
  });

  it('groups 2, 3 and 4 images into one album each', () => {
    for (const count of [2, 3, 4]) {
      const result = groupAlbumItems(images(count));
      assert.equal(result.length, 1, `count ${count}`);
      assert.equal(albumAt(result, 0).messages.length, count);
      assert.deepEqual(albumAt(result, 0).revokedMessages, []);
    }
  });

  it('groups 5 images into one album', () => {
    const result = groupAlbumItems(images(5));
    assert.equal(result.length, 1);
    assert.equal(albumAt(result, 0).messages.length, 5);
  });

  it('groups 105 images into one album (counter shows +102)', () => {
    const result = groupAlbumItems(images(105));
    assert.equal(result.length, 1);
    const album = albumAt(result, 0);
    assert.equal(album.messages.length, 105);
    assert.equal(album.messages.length - 3, 102);
  });

  it('album key and timestamp come from the first/last live image', () => {
    const result = groupAlbumItems(images(3));
    const album = albumAt(result, 0);
    assert.equal(album.key, 'album:img-0');
    assert.equal(album.timestamp, album.messages[2].timestamp);
    assert.equal(album.timestampMs, Date.parse(album.messages[2].timestamp));
  });

  it('keeps the album key stable when an image is appended at the end', () => {
    const before = albumAt(groupAlbumItems(images(3)), 0);
    const after = albumAt(groupAlbumItems(images(4)), 0);
    assert.equal(after.key, before.key);
  });

  it('groups images exactly 60 seconds apart', () => {
    const result = groupAlbumItems([item(message('a', 0)), item(message('b', 60))]);
    assert.deepEqual(kinds(result), ['album']);
  });

  it('cuts the run when the gap exceeds 60 seconds', () => {
    const result = groupAlbumItems([
      item(message('a', 0)),
      item(message('b', 10)),
      item(message('c', 71)),
      item(message('d', 81)),
    ]);
    assert.deepEqual(kinds(result), ['album', 'album']);
    assert.deepEqual(
      albumAt(result, 0).messages.map((msg) => msg.id),
      ['a', 'b'],
    );
    assert.deepEqual(
      albumAt(result, 1).messages.map((msg) => msg.id),
      ['c', 'd'],
    );
  });

  it('cuts on a different sender', () => {
    const result = groupAlbumItems([
      item(message('a', 0)),
      item(message('b', 5)),
      item(message('c', 10, {sender_jid: OTHER_SENDER})),
      item(message('d', 15, {sender_jid: OTHER_SENDER})),
    ]);
    assert.deepEqual(kinds(result), ['album', 'album']);
    assert.deepEqual(
      albumAt(result, 1).messages.map((msg) => msg.id),
      ['c', 'd'],
    );
  });

  it('cuts on a different direction', () => {
    const result = groupAlbumItems([
      item(message('a', 0)),
      item(message('b', 5)),
      item(message('c', 10, {is_from_me: true})),
      item(message('d', 15, {is_from_me: true})),
    ]);
    assert.deepEqual(kinds(result), ['album', 'album']);
  });

  it('a captioned image joins the album wherever it sits', () => {
    // First, middle and last positions.
    for (const captionedIndex of [0, 2, 4]) {
      const items = images(5).map((entry, index) =>
        index === captionedIndex && entry.kind === 'message'
          ? item({...entry.message, content: 'شوف دي'})
          : entry,
      );
      const result = groupAlbumItems(items);
      assert.equal(result.length, 1, `captioned index ${captionedIndex}`);
      const album = albumAt(result, 0);
      assert.equal(album.messages.length, 5);
      assert.deepEqual(albumCaptions(album.messages), ['شوف دي']);
    }
  });

  it('a caption on an image hidden behind the counter is kept', () => {
    const items = images(10).map((entry, index) =>
      index === 9 && entry.kind === 'message'
        ? item({...entry.message, content: 'آخر صنف'})
        : entry,
    );
    const result = groupAlbumItems(items);
    assert.equal(result.length, 1);
    const album = albumAt(result, 0);
    assert.equal(album.messages.length, 10);
    assert.deepEqual(albumCaptions(album.messages), ['آخر صنف']);
  });

  it('multiple captions are all kept in message order', () => {
    const result = groupAlbumItems([
      item(message('a', 0, {content: 'الأول'})),
      item(message('b', 5)),
      item(message('c', 10, {content: 'الثاني'})),
      item(message('d', 15, {content: '   '})),
      item(message('e', 20, {content: 'الثالث'})),
    ]);
    assert.equal(result.length, 1);
    assert.deepEqual(albumCaptions(albumAt(result, 0).messages), [
      'الأول',
      'الثاني',
      'الثالث',
    ]);
  });

  it('a whitespace-only caption is not a caption and still groups', () => {
    const result = groupAlbumItems([
      item(message('a', 0, {content: '   '})),
      item(message('b', 5)),
    ]);
    assert.deepEqual(kinds(result), ['album']);
    assert.deepEqual(albumCaptions(albumAt(result, 0).messages), []);
  });

  it('a single captioned image stays an ordinary bubble', () => {
    const result = groupAlbumItems([item(message('a', 0, {content: 'شوف دي'}))]);
    assert.deepEqual(kinds(result), ['message']);
  });

  it('absorbs a revoked image without counting it, keeping its notice data', () => {
    const revoked = message('gone', 5, {
      is_revoked: true,
      revoked_at: new Date(BASE_MS + 60_000).toISOString(),
      content: 'retained caption',
    });
    const result = groupAlbumItems([item(message('a', 0)), item(revoked), item(message('b', 10))]);
    assert.equal(result.length, 1);
    const album = albumAt(result, 0);
    assert.deepEqual(
      album.messages.map((msg) => msg.id),
      ['a', 'b'],
    );
    assert.deepEqual(
      album.revokedMessages.map((msg) => msg.id),
      ['gone'],
    );
    assert.equal(album.revokedMessages[0].content, 'retained caption');
  });

  it('evidence case: 108 images with 3 revoked in the middle form one album of 105 + 3 revoked', () => {
    const items: TimelineItem[] = [];
    let offset = 0;
    for (let index = 0; index < 108; index += 1) {
      const revoked = index === 40 || index === 41 || index === 80;
      items.push(
        item(
          message(`img-${index}`, offset, revoked ? {is_revoked: true} : {}),
        ),
      );
      offset += 5;
    }
    const result = groupAlbumItems(items);
    assert.equal(result.length, 1);
    const album = albumAt(result, 0);
    assert.equal(album.messages.length, 105);
    assert.deepEqual(
      album.revokedMessages.map((msg) => msg.id),
      ['img-40', 'img-41', 'img-80'],
    );
  });

  it('one live image plus revoked images is not an album', () => {
    const result = groupAlbumItems([
      item(message('a', 0)),
      item(message('gone-1', 5, {is_revoked: true})),
      item(message('gone-2', 10, {is_revoked: true})),
    ]);
    assert.deepEqual(kinds(result), ['message', 'message', 'message']);
    assert.deepEqual(
      result.map((entry) => (entry.kind === 'message' ? entry.message.id : entry.kind)),
      ['a', 'gone-1', 'gone-2'],
    );
  });

  it('a revoked image from another sender is not absorbed', () => {
    const result = groupAlbumItems([
      item(message('a', 0)),
      item(message('b', 5)),
      item(message('gone', 10, {is_revoked: true, sender_jid: OTHER_SENDER})),
      item(message('c', 15)),
      item(message('d', 20)),
    ]);
    assert.deepEqual(kinds(result), ['album', 'message', 'album']);
  });

  it('stickers and videos never group and cut the run', () => {
    for (const mediaType of ['sticker', 'video', 'document']) {
      const result = groupAlbumItems([
        item(message('a', 0)),
        item(message('b', 5)),
        item(message('mid', 10, {media_type: mediaType})),
        item(message('c', 15)),
        item(message('d', 20)),
      ]);
      assert.deepEqual(kinds(result), ['album', 'message', 'album'], mediaType);
    }
    const stickersOnly = groupAlbumItems([
      item(message('s1', 0, {media_type: 'sticker'})),
      item(message('s2', 5, {media_type: 'sticker'})),
    ]);
    assert.deepEqual(kinds(stickersOnly), ['message', 'message']);
  });

  it('text and lifecycle items cut the run', () => {
    const text = item(message('text', 10, {media_type: '', content: 'تمام'}));
    const lifecycle: TimelineItem = {
      kind: 'lifecycle',
      key: 'life:1',
      timestamp: new Date(BASE_MS + 10_000).toISOString(),
      timestampMs: BASE_MS + 10_000,
      event: {
        id: 1,
        device_id: 'test-line',
        chat_jid: SENDER,
        event_type: 'assigned',
        actor_user_id: null,
        actor_name: '',
        target_user_id: null,
        target_name: '',
        note: '',
        created_at: new Date(BASE_MS + 10_000).toISOString(),
        created_at_ms: BASE_MS + 10_000,
      },
    };
    for (const cutter of [text, lifecycle]) {
      const result = groupAlbumItems([
        item(message('a', 0)),
        item(message('b', 5)),
        cutter,
        item(message('c', 15)),
        item(message('d', 20)),
      ]);
      assert.equal(result.length, 3);
      assert.equal(result[0].kind, 'album');
      assert.equal(result[2].kind, 'album');
    }
  });

  it('reactions in the middle cut the run and the reacted image stands alone', () => {
    const reacted = message('reacted', 10, {
      reactions: [
        {emoji: '❤️', sender_jid: OTHER_SENDER, is_from_me: false, timestamp: new Date(BASE_MS).toISOString()},
      ],
    });
    const result = groupAlbumItems([
      item(message('a', 0)),
      item(message('b', 5)),
      item(reacted),
      item(message('c', 15)),
      item(message('d', 20)),
    ]);
    assert.deepEqual(kinds(result), ['album', 'message', 'album']);
    const standalone = result[1];
    assert.equal(standalone.kind === 'message' && standalone.message.id, 'reacted');
  });

  it('reactions on the last live image stay inside the album', () => {
    const reacted = message('reacted', 10, {
      reactions: [
        {emoji: '👍', sender_jid: OTHER_SENDER, is_from_me: false, timestamp: new Date(BASE_MS).toISOString()},
      ],
    });
    const result = groupAlbumItems([item(message('a', 0)), item(message('b', 5)), item(reacted)]);
    assert.equal(result.length, 1);
    assert.deepEqual(
      albumAt(result, 0).messages.map((msg) => msg.id),
      ['a', 'b', 'reacted'],
    );
  });

  it('a quote or edit marker in the middle cuts; at the end it stays', () => {
    const quoted = message('quoted', 10, {
      context_metadata: JSON.stringify({replied_to_id: 'older'}),
    });
    const edited = message('edited', 10, {is_edited: true});
    for (const special of [quoted, edited]) {
      const middle = groupAlbumItems([
        item(message('a', 0)),
        item(message('b', 5)),
        item(special),
        item(message('c', 15)),
        item(message('d', 20)),
      ]);
      assert.deepEqual(kinds(middle), ['album', 'message', 'album'], special.id);

      const atEnd = groupAlbumItems([item(message('a', 0)), item(message('b', 5)), item(special)]);
      assert.equal(atEnd.length, 1, special.id);
      assert.equal(albumAt(atEnd, 0).messages.length, 3, special.id);
    }
  });

  it('two special images at the end do not hide the first one in an album', () => {
    const first = message('first', 10, {is_edited: true});
    const second = message('second', 15, {is_edited: true});
    const result = groupAlbumItems([
      item(message('a', 0)),
      item(message('b', 5)),
      item(first),
      item(second),
    ]);
    assert.deepEqual(kinds(result), ['album', 'message', 'message']);
  });

  it('empty-emoji reaction residue does not cut the run', () => {
    const residue = message('a', 0, {
      reactions: [
        {emoji: '', sender_jid: OTHER_SENDER, is_from_me: false, timestamp: new Date(BASE_MS).toISOString()},
      ],
    });
    const result = groupAlbumItems([item(residue), item(message('b', 5))]);
    assert.deepEqual(kinds(result), ['album']);
  });
});
