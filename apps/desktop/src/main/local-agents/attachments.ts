/**
 * Files the person attaches to a message for a local agent.
 *
 * The Studio uploads an attachment to Flexkit's file store, as it does for
 * the cloud agent, and names it by its address there. The app fetches each
 * one into the turn's own folder, where the agent can read it: text is put
 * into the message itself, an image or a PDF is handed to the program as a
 * file. Nothing is fetched from any other host, and nothing with a sign-in.
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LocalAgentRefusal } from './service.ts';

export const ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024;
export const ATTACHMENTS_MAX_PER_MESSAGE = 10;
/** How much of a text file is put into the message. */
const TEXT_MAX_CHARS = 200_000;

export interface ChatAttachment {
  filename: string;
  mediaType: string;
  sizeBytes: number;
  url: string;
  sha256?: string;
}

export type FileKind = 'image' | 'pdf' | 'text';

/** An attachment on this computer, for the program to read. */
export interface TurnFile {
  filename: string;
  kind: Exclude<FileKind, 'text'>;
  mediaType: string;
  path: string;
}

/** The public host of a Vercel Blob store, which is where Flexkit keeps uploads. */
const STORE_HOST = /^[a-z0-9]+\.public\.blob\.vercel-storage\.com$/;
const SHA256 = /^[a-f0-9]{64}$/;
const TEXT_TYPES = new Set([
  'application/graphql',
  'application/json',
  'application/sql',
  'application/x-ndjson',
  'application/xml',
  'application/yaml',
]);
const IMAGE_TYPES = new Set(['image/gif', 'image/jpeg', 'image/png', 'image/webp']);

export function fileKind(mediaType: string): FileKind | null {
  if (IMAGE_TYPES.has(mediaType)) {
    return 'image';
  }

  if (mediaType === 'application/pdf') {
    return 'pdf';
  }

  return mediaType.startsWith('text/') || TEXT_TYPES.has(mediaType) ? 'text' : null;
}

/** A name that is safe as a file's name on this computer. */
export function safeFilename(filename: string): string {
  const base = filename.split(/[/\\]/).pop()?.trim() ?? '';
  const safe = base
    .replace(/[^a-zA-Z0-9._-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+/, '')
    .slice(0, 120);

  return safe || 'file';
}

/**
 * Where the signed-in person's chat uploads in a project are, as Flexkit
 * says: the file store's origin and the path they all begin with.
 */
export interface UploadPlace {
  origin: string;
  prefix: string;
}

/** Flexkit's answer about where uploads are, or null when it is not a proper one. */
export function readUploadPlace(value: unknown, projectId: string): UploadPlace | null {
  const { origin, prefix } = typeof value === 'object' && value !== null ? (value as { [key: string]: unknown }) : {};

  if (typeof origin !== 'string' || typeof prefix !== 'string') {
    return null;
  }

  let url: URL;

  try {
    url = new URL(origin);
  } catch {
    return null;
  }

  return url.protocol === 'https:' &&
    url.origin === origin &&
    STORE_HOST.test(url.hostname) &&
    new RegExp(`^${projectId}/chat-uploads/[A-Za-z0-9-]{1,64}/$`).test(prefix)
    ? { origin, prefix }
    : null;
}

/**
 * Whether an address is one of this project's chat uploads in Flexkit's file
 * store. The page names the address, so it is checked before anything is
 * fetched: only that host, over HTTPS, and only this project's uploads. With
 * `place`, only Flexkit's own store and the signed-in person's own uploads.
 */
export function isChatUploadUrl(value: string, projectId: string, place?: UploadPlace): boolean {
  let url: URL;

  try {
    url = new URL(value);
  } catch {
    return false;
  }

  let path: string;

  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    return false;
  }

  return (
    url.protocol === 'https:' &&
    url.username === '' &&
    url.password === '' &&
    url.port === '' &&
    STORE_HOST.test(url.hostname) &&
    path.startsWith(`/${projectId}/chat-uploads/`) &&
    !path.split('/').includes('..') &&
    (place === undefined ||
      (url.origin === place.origin &&
        path.startsWith(`/${place.prefix}`) &&
        /^[^/]+$/.test(path.slice(place.prefix.length + 1))))
  );
}

/**
 * The attachments of a message as the page sent them. Throws a refusal the
 * person can read for anything that is not a supported upload of this project.
 */
export function readAttachments(value: unknown, projectId: string, place?: UploadPlace): ChatAttachment[] {
  if (value === undefined || value === null) {
    return [];
  }

  if (!Array.isArray(value)) {
    throw new LocalAgentRefusal('The attached files could not be read.');
  }

  if (value.length > ATTACHMENTS_MAX_PER_MESSAGE) {
    throw new LocalAgentRefusal(`A message can include at most ${ATTACHMENTS_MAX_PER_MESSAGE.toString()} files.`);
  }

  const attachments: ChatAttachment[] = [];
  const seen = new Set<string>();

  for (const entry of value) {
    const item = typeof entry === 'object' && entry !== null ? (entry as { [key: string]: unknown }) : {};
    const { filename, mediaType, sha256, sizeBytes, url } = item;

    if (typeof url !== 'string' || !isChatUploadUrl(url, projectId, place)) {
      throw new LocalAgentRefusal('One of the attached files could not be verified.');
    }

    if (seen.has(url)) {
      continue;
    }

    seen.add(url);

    const name = safeFilename(typeof filename === 'string' ? filename : '');

    if (typeof mediaType !== 'string' || fileKind(mediaType) === null) {
      throw new LocalAgentRefusal(`"${name}" is not a supported file type.`);
    }

    if (
      typeof sizeBytes !== 'number' ||
      !Number.isFinite(sizeBytes) ||
      sizeBytes < 0 ||
      sizeBytes > ATTACHMENT_MAX_BYTES
    ) {
      throw new LocalAgentRefusal(`"${name}" is larger than a message can carry.`);
    }

    attachments.push({
      filename: name,
      mediaType,
      sizeBytes,
      url,
      ...(typeof sha256 === 'string' && SHA256.test(sha256) ? { sha256 } : {}),
    });
  }

  return attachments;
}

/** Fetches one upload, with no sign-in, no redirect and no more than a file may weigh. */
export async function downloadUpload(url: string): Promise<Buffer> {
  const response = await fetch(url, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(60_000) });

  if (!response.ok || !response.body) {
    throw new Error(`The file store answered ${response.status.toString()}.`);
  }

  const chunks: Buffer[] = [];
  let size = 0;

  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;

    if (size > ATTACHMENT_MAX_BYTES) {
      throw new Error('The file is too large.');
    }

    chunks.push(Buffer.from(chunk));
  }

  return Buffer.concat(chunks);
}

function inlined(attachment: ChatAttachment, content: string): string {
  const cut = content.length > TEXT_MAX_CHARS;

  return [
    `[Attached file "${attachment.filename}" (${attachment.mediaType}):]`,
    cut ? content.slice(0, TEXT_MAX_CHARS) : content,
    `[End of "${attachment.filename}"${cut ? `. Only the first ${TEXT_MAX_CHARS.toString()} characters are shown` : ''}]`,
  ].join('\n');
}

/**
 * Brings a message's attachments to this computer. Text files come back as
 * text to put ahead of the message; images and PDFs are written into `dir`
 * (created when needed) and come back as files for the program.
 */
export async function fetchAttachments({
  attachments,
  dir,
  download = downloadUpload,
}: {
  attachments: readonly ChatAttachment[];
  dir: string;
  download?: (url: string) => Promise<Buffer>;
}): Promise<{ files: TurnFile[]; text: string }> {
  const files: TurnFile[] = [];
  const texts: string[] = [];

  for (const [index, attachment] of attachments.entries()) {
    const kind = fileKind(attachment.mediaType);
    let content: Buffer;

    try {
      content = await download(attachment.url);
    } catch {
      throw new LocalAgentRefusal(`"${attachment.filename}" could not be fetched. Attach it again.`);
    }

    if (kind === 'text') {
      texts.push(inlined(attachment, content.toString('utf8')));
    } else if (kind !== null) {
      const path = join(dir, `${(index + 1).toString()}-${attachment.filename}`);

      await mkdir(dir, { recursive: true, mode: 0o700 });
      await writeFile(path, content, { mode: 0o600 });
      files.push({ filename: attachment.filename, kind, mediaType: attachment.mediaType, path });
    }
  }

  return { files, text: texts.join('\n\n') };
}

/** What stands for a message that has files and no words, in titles and lists. */
export function attachmentsSummary(attachments: readonly ChatAttachment[]): string {
  return `Attached: ${attachments.map((attachment) => attachment.filename).join(', ')}`;
}

/** What a program is told about files it has to open itself. */
export function filesNote(files: readonly TurnFile[], how: string): string {
  return [
    `The person attached ${files.length === 1 ? 'this file' : 'these files'} to their message. ${how}`,
    ...files.map((file) => `- ${file.path} (${file.mediaType}, attached as "${file.filename}")`),
  ].join('\n');
}
