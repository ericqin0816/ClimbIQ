/** Upright video frames at a steady rate, for scripts that look at private recordings. Needs ffmpeg on the path. */
import { spawn } from "node:child_process";

function run(command, args) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const out = []; let err = "";
    child.stdout.on("data", chunk => out.push(chunk));
    child.stderr.on("data", chunk => { err += chunk; });
    child.on("error", fail);
    child.on("close", code => code === 0 ? done(Buffer.concat(out)) : fail(new Error(`${command} ${code}: ${err.slice(-400)}`)));
  });
}

export async function clipSize(file) {
  const { streams: [stream], format } = JSON.parse(await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:stream_side_data=rotation:format=duration", "-of", "json", file]));
  const turned = Math.abs(stream.side_data_list?.find(item => item.rotation != null)?.rotation ?? 0) % 180 === 90;
  return { width: turned ? stream.height : stream.width, height: turned ? stream.width : stream.height, duration: Number(format.duration) };
}

/**
 * Each frame is the one on screen at its time. Decodes a few seconds at a time,
 * so a long clip does not fill the memory.
 */
export async function* clipFrames(file, { from = 0, to = Infinity, perSecond = 2, longest = 1280, chunk = 10 } = {}) {
  const size = await clipSize(file), shrink = Math.min(1, longest / Math.max(size.width, size.height));
  const width = Math.round(size.width * shrink / 2) * 2, height = Math.round(size.height * shrink / 2) * 2, bytes = width * height * 3, end = Math.min(to, size.duration - 0.05);
  for (let start = from; start < end; start += chunk) {
    const raw = await run("ffmpeg", ["-v", "error", "-threads", "3", "-ss", String(start), "-t", String(Math.min(chunk, end - start)), "-i", file, "-map", "0:v:0",
      "-vf", `fps=${perSecond}:start_time=0:round=up,scale=${width}:${height}:flags=area,format=rgb24`, "-f", "rawvideo", "-"]);
    for (let at = 0; (at + 1) * bytes <= raw.length; at++) yield { time: start + at / perSecond, width, height, rgb: new Uint8Array(raw.buffer, raw.byteOffset + at * bytes, bytes) };
  }
}
