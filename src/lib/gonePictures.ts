// Pictures a conversation names whose files are no longer there: moved or
// deleted since, on a disk that is not connected, or cleared with the system's
// temp folder, where screenshots were kept before v2.4.8's pictures folder.
//
// Each turn sends the conversation's pictures again from their files, and the
// engine refuses a prompt with one it cannot read — so one lost screenshot
// ended every message after it.

import { missingPictures } from "./ipc";

type WithPictures = { content: string; images?: string[] };

/** The conversation without the pictures that are gone; the message each was
 *  in says so, for the model. Messages that keep theirs are the same objects,
 *  and with none gone so is the list. */
export async function withoutGonePictures<T extends WithPictures>(messages: T[], zh: boolean): Promise<T[]> {
  const named = [...new Set(messages.flatMap((m) => m.images ?? []))];
  if (!named.length) return messages;
  let gone: Set<string>;
  try {
    const got: unknown = await missingPictures(named);
    gone = new Set(Array.isArray(got) ? got.map(String) : []);
  } catch {
    return messages;
  }
  if (!gone.size) return messages;
  return messages.map((m) => {
    const left = m.images?.filter((p) => !gone.has(p));
    const n = (m.images?.length ?? 0) - (left?.length ?? 0);
    if (!n) return m;
    const note = zh
      ? `\n[这条消息附带的 ${n} 张图片文件已不在,没有附上;如需查看,请重新截图或重新打开]`
      : `\n[${n} image file${n === 1 ? "" : "s"} sent with this message ${n === 1 ? "is" : "are"} no longer there and not attached — capture or open again if needed]`;
    // A turn's text is kept as it was sent, so it may say so already.
    return { ...m, images: left, content: m.content.includes(note) ? m.content : m.content + note };
  });
}

/** The engine could not take the pictures in this prompt at all: a file it
 *  cannot read, a vision prefill that failed, or a tokenizer that refused
 *  one. In llama.cpp's words, the MLX library's, and Inkling's. */
export function failedOnPictures(e: unknown): boolean {
  return /图文预填充失败|多模态分词失败|multimodal prefill failed|multimodal tokenization failed|无法读取图片|(?:failed to|cannot|unable to) (?:read|load) image/i.test(
    e instanceof Error ? e.message : String(e),
  );
}
