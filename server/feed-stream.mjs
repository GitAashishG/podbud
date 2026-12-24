import { SaxesParser } from 'saxes';
import { HttpError, publicUrl } from './input.mjs';

export const MAX_FEED_BYTES = 32 * 1024 * 1024;
export const MAX_FEED_ITEMS = 1000;
export const FEED_CHUNK_CHARS = 16 * 1024;
const MAX_TOKEN_CHARS = 256 * 1024;
const MAX_RECORD_CHARS = 128 * 1024;
const MAX_FIELD_CHARS = 96 * 1024;
const FIELDS = new Set(['title', 'author', 'description', 'subtitle', 'summary', 'content', 'encoded', 'guid', 'id', 'pubDate', 'published', 'updated', 'date', 'duration', 'image', 'thumbnail', 'logo', 'icon', 'enclosure', 'link']);
const ATTRIBUTES = new Set(['href', 'url', 'type', 'rel', 'medium']);
const LONG_FIELDS = new Set(['description', 'subtitle', 'summary', 'content', 'encoded']);
const local = name => name.slice(name.lastIndexOf(':') + 1);
const invalid = message => {
  const error = new HttpError(502, message || 'The source did not return valid RSS or Atom.');
  error.code = 'FEED_INVALID';
  return error;
};

// SAX parsers also buffer individual tokens. Bound comments, CDATA, text runs,
// processing instructions and quoted attributes before passing chunks to SAX.
class TokenBound {
  state = 'text';
  length = 0;
  prefix = '';
  tail = '';
  quote = '';

  count(length) {
    this.length += length;
    if (this.length > MAX_TOKEN_CHARS) throw invalid('A feed XML token exceeds the 256 KiB safety limit.');
  }

  write(chunk) {
    let index = 0;
    while (index < chunk.length) {
      if (this.state === 'text') {
        const next = chunk.indexOf('<', index);
        this.count((next < 0 ? chunk.length : next) - index);
        if (next < 0) return;
        this.state = 'tag'; this.prefix = '<'; this.length = 1;
        index = next + 1;
        continue;
      }
      if (this.state === 'comment' || this.state === 'cdata' || this.state === 'pi') {
        const end = this.state === 'comment' ? '-->' : this.state === 'cdata' ? ']]>' : '?>';
        if (this.tail) {
          const cross = (this.tail + chunk.slice(index, index + end.length - 1)).indexOf(end);
          if (cross >= 0 && cross < this.tail.length) {
            const consumed = cross + end.length - this.tail.length;
            this.count(consumed); index += consumed; this.reset();
            continue;
          }
        }
        const next = chunk.indexOf(end, index);
        if (next < 0) {
          this.count(chunk.length - index);
          this.tail = (this.tail + chunk.slice(Math.max(index, chunk.length - 2))).slice(-2);
          return;
        }
        this.count(next + end.length - index);
        index = next + end.length; this.reset();
        continue;
      }
      const character = chunk[index++];
      this.count(1);
      if (this.prefix.length < 10) {
        this.prefix += character;
        const prefix = this.prefix.toUpperCase();
        if (prefix === '<!DOCTYPE' || prefix === '<!ENTITY') throw invalid('Feed document declarations are not supported.');
        if (this.prefix === '<!--') { this.state = 'comment'; this.tail = ''; continue; }
        if (this.prefix === '<![CDATA[') { this.state = 'cdata'; this.tail = ''; continue; }
        if (this.prefix === '<?') { this.state = 'pi'; this.tail = ''; continue; }
      }
      if (this.quote) {
        if (character === this.quote) this.quote = '';
      } else if (character === '"' || character === "'") this.quote = character;
      else if (character === '>') this.reset();
    }
  }

  reset() { this.state = 'text'; this.length = 0; this.prefix = ''; this.tail = ''; this.quote = ''; }
}

function baseUrl(value, parent) {
  if (!value) return parent;
  try { return publicUrl(value, parent).href; } catch { return parent; }
}

// Only the current item's selected scalar fields are retained. The complete
// document is still parsed, so a valid prefix cannot hide malformed trailing XML.
export function createFeedReader(documentUrl, onItem, { itemLimit = MAX_FEED_ITEMS } = {}) {
  const parser = new SaxesParser({ xmlns: false, position: false });
  const tokens = new TokenBound();
  const stack = [];
  const header = Object.create(null);
  let format, channelDepth = 0, channelSeen = false, rootClosed = false;
  let item, itemDepth = 0, recordChars = 0, count = 0, capture;
  let attributeCount = 0, itemFields = 0, headerFields = 0;

  const addText = value => {
    if (!capture || !value) return;
    for (let index = capture.depth; index < stack.length; index++) {
      if (stack[index].local === 'script' || stack[index].local === 'style') return;
    }
    const room = Math.min((capture.long ? MAX_FIELD_CHARS : 8192) - capture.value.length, capture.long ? MAX_RECORD_CHARS - recordChars : 8192);
    if (room <= 0) return;
    const addition = value.slice(0, room);
    capture.value += addition;
    if (capture.long) recordChars += addition.length;
  };

  parser.on('error', () => { throw invalid(); });
  parser.on('doctype', () => { throw invalid('Feed document declarations are not supported.'); });
  parser.on('opentagstart', () => { attributeCount = 0; });
  parser.on('attribute', attribute => {
    if (++attributeCount > 64 || attribute.name.length > 256 || attribute.value.length > 16 * 1024) throw invalid('A feed XML attribute exceeds the safety limit.');
  });
  parser.on('opentag', tag => {
    if (stack.length >= 64 || tag.name.length > 256) throw invalid('The feed XML nesting exceeds the safety limit.');
    const name = local(tag.name);
    const base = baseUrl(tag.attributes['xml:base'], stack.at(-1)?.base || documentUrl);
    stack.push({ local: name, base });
    const depth = stack.length;
    if (depth === 1) {
      if (!['rss', 'feed', 'RDF'].includes(name)) throw invalid('The source is not an RSS or Atom feed.');
      format = name;
      if (name === 'feed') { channelDepth = 1; channelSeen = true; header['@_xml:base'] = base; }
    }
    if (depth === 2 && name === 'channel' && ['rss', 'RDF'].includes(format)) {
      channelDepth = 2; channelSeen = true; header['@_xml:base'] = base;
    }
    const isItem = (format === 'feed' && name === 'entry' && depth === 2) || (name === 'item' && ((format === 'rss' && depth === channelDepth + 1 && channelSeen) || (format === 'RDF' && depth === 2)));
    if (isItem) {
      count++;
      itemDepth = depth;
      item = count <= itemLimit ? { '@_xml:base': base } : undefined;
      recordChars = 0;
      itemFields = 0;
      capture = undefined;
      return;
    }
    const record = itemDepth ? item : channelSeen && depth === channelDepth + 1 ? header : undefined;
    const direct = itemDepth ? depth === itemDepth + 1 : depth === channelDepth + 1;
    if (record && direct && FIELDS.has(name)) {
      if ((itemDepth ? ++itemFields : ++headerFields) > 64) throw invalid('A feed record contains too many metadata fields.');
      let key = name;
      if (name === 'encoded') key = 'content:encoded';
      if (name === 'date') key = 'dc:date';
      if (name === 'image' && tag.attributes.href) key = 'itunes:image';
      if (name === 'thumbnail') key = 'media:thumbnail';
      if (name === 'content' && (tag.attributes.medium === 'audio' || /^audio\//i.test(tag.attributes.type || ''))) key = 'media:content';
      const attributes = Object.create(null);
      for (const [attribute, value] of Object.entries(tag.attributes)) {
        if (ATTRIBUTES.has(attribute)) attributes[`@_${attribute}`] = value;
      }
      const field = attributes;
      const existing = record[key];
      if (existing === undefined) record[key] = field;
      else if (['link', 'enclosure', 'media:content'].includes(key)) {
        if (Array.isArray(existing)) { if (existing.length < 16) existing.push(field); }
        else record[key] = [existing, field];
      }
      capture = { depth, field, value: '', image: name === 'image', long: LONG_FIELDS.has(name) };
    } else if (capture) {
      addText(' ');
      if (capture.image && depth === capture.depth + 1 && name === 'url') capture.imageUrl = '';
    }
  });
  const content = value => {
    addText(value);
    if (capture?.imageUrl !== undefined && stack.at(-1)?.local === 'url') capture.imageUrl = (capture.imageUrl + value).slice(0, 4097);
  };
  parser.on('text', content);
  parser.on('cdata', content);
  parser.on('closetag', () => {
    const depth = stack.length;
    if (capture && depth === capture.depth) {
      capture.field['#text'] = capture.value;
      if (capture.imageUrl !== undefined) capture.field.url = capture.imageUrl;
      capture = undefined;
    } else if (capture) addText(' ');
    if (itemDepth && depth === itemDepth) {
      if (item) onItem(item, header);
      item = undefined; itemDepth = 0; recordChars = 0;
    }
    stack.pop();
    if (depth === 1) rootClosed = true;
  });

  return {
    header,
    get itemCount() { return count; },
    get rootClosed() { return rootClosed; },
    write(chunk) {
      tokens.write(chunk);
      parser.write(chunk);
    },
    end() {
      parser.close();
      if (!channelSeen || !rootClosed) throw invalid('The source is not a complete RSS or Atom feed.');
    },
  };
}
