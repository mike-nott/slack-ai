/**
 * Slack files: download what people share (files:read) and upload with the
 * three-step external flow (files:write).
 */

/** Download a user-shared file (files:read scope; url_private_download). */
export async function downloadSlackFile(token: string, url: string): Promise<Uint8Array> {
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    redirect: "follow"
  });
  if (!res.ok) throw new Error(`file download failed: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

export async function uploadFileToSlack(args: {
  token: string;
  channel: string;
  threadTs?: string;
  filename: string;
  bytes: Uint8Array;
  comment?: string;
}): Promise<{ ok: boolean; error?: string }> {
  const bytes = args.bytes;
  // Step 1: get an upload URL.
  const urlRes = await fetch("https://slack.com/api/files.getUploadURLExternal", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${args.token}`,
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: `filename=${encodeURIComponent(args.filename)}&length=${bytes.length}`
  });
  const urlData = (await urlRes.json()) as {
    ok: boolean;
    error?: string;
    upload_url?: string;
    file_id?: string;
  };
  if (!urlData.ok || !urlData.upload_url || !urlData.file_id) {
    return { ok: false, error: `getUploadURLExternal: ${urlData.error}` };
  }

  // Step 2: POST the raw bytes.
  const putRes = await fetch(urlData.upload_url, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: bytes
  });
  if (!putRes.ok) return { ok: false, error: `upload POST: HTTP ${putRes.status}` };

  // Step 3: complete + post into the conversation.
  const completeRes = await fetch("https://slack.com/api/files.completeUploadExternal", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${args.token}`,
      "Content-Type": "application/json; charset=utf-8"
    },
    body: JSON.stringify({
      files: [{ id: urlData.file_id, title: args.filename }],
      channel_id: args.channel,
      ...(args.threadTs ? { thread_ts: args.threadTs } : {}),
      ...(args.comment ? { initial_comment: args.comment } : {})
    })
  });
  const completeData = (await completeRes.json()) as { ok: boolean; error?: string };
  return completeData.ok
    ? { ok: true }
    : { ok: false, error: `completeUploadExternal: ${completeData.error}` };
}
