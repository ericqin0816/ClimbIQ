import { describe, expect, it } from "vitest";
import { clockSeconds, stoppedClocks, type ClockReading } from "./clockTimes";

const plain = (text: string) => text.replace(/[.:]/g, "");
const seen = (text: string, times: number[], sure = 0.9, x = 0.5): ClockReading[] =>
  times.map(time => ({ time, texts: [text], chance: digits => digits === plain(text) ? sure : 0, x, y: 0.2, width: 0.1, height: 0.03 }));

describe("clockSeconds", () => {
  it.each([
    ["6.36", 6.36], ["28.94", 28.94], ["06:63", 6.63], ["0:05.76", 5.76], ["008.094", 8.094], [":5.76", 5.76], ["0:07.741", 7.741], ["00:07.74", 7.74],
    ["636", 6.36], ["1432", 14.32], ["00830", 8.3], ["000830", 8.3], ["007741", 7.741], ["5166", 5.166], ["51.66", 51.66],
    ["05783", 5.783], ["13437", 13.437], ["01432", 14.32], ["0:5783", 57.83],
  ])("reads %s", (text, seconds) => { expect(clockSeconds(text)?.seconds).toBe(seconds); });

  it.each(["", "36", "5.7", "0:05.7", "1:05.76", "3.21", "161718", "9:4:2", "00:00", "2024", "7.00", "0:33.00", "65.578", "05.200"])("refuses %s", text => { expect(clockSeconds(text)).toBeNull(); });
});

describe("stoppedClocks", () => {
  it("needs the same time again and again", () => {
    expect(stoppedClocks(seen("6.36", [12]))).toEqual([]);
    expect(stoppedClocks(seen("6.36", [12, 12.25]))).toEqual([]);
    expect(stoppedClocks(seen("6.36", [12, 12.05, 12.1]))).toEqual([]);
    expect(stoppedClocks(seen("6.36", [12, 12.125, 12.25]))).toHaveLength(1);
    expect(stoppedClocks(seen("6.36", [12, 12.5], 0.3))).toEqual([]);
    expect(stoppedClocks(seen("6.36", [12, 12.5, 13, 13.5]))).toMatchObject([{ seconds: 6.36, decimals: 2, readings: 4 }]);
  });

  it("ignores a running clock and the odd misreading", () => {
    const running = [8, 8.5, 9, 9.5].flatMap((value, index) => seen(value.toFixed(2), [10 + index * 0.5]));
    expect(stoppedClocks([...running, ...seen("6.36", [12, 12.5, 13, 13.5]), ...seen("6.86", [14, 14.5, 15], 0.7)]).map(({ seconds }) => seconds)).toEqual([6.36]);
  });

  it("keeps both clocks of a race", () => {
    expect(stoppedClocks([...seen("5.76", [17, 18, 19], 0.9, 0.2), ...seen("6.30", [18, 19, 20], 0.8, 0.8)]).map(({ seconds }) => seconds)).toEqual([5.76, 6.3]);
  });

  it("adds up looks that are too blurred to read", () => {
    const blurred = [13, 13.5, 14, 14.5].map(time => ({ ...seen("6.3", [time])[0], chance: (digits: string) => digits === "636" ? 0.3 : digits === "630" ? 0.1 : 0 }));
    expect(stoppedClocks([...seen("6.36", [12]), ...blurred])).toMatchObject([{ seconds: 6.36, readings: 5 }]);
  });

  it("keeps two close times when both are in view at once", () => {
    expect(stoppedClocks([...seen("5.81", [17, 18, 19], 0.9, 0.2), ...seen("5.87", [17, 18, 19], 0.8, 0.8)]).map(({ seconds }) => seconds)).toEqual([5.81, 5.87]);
  });

  it("prefers the full time over one with an end digit missing", () => {
    expect(stoppedClocks([...seen("4.32", [24, 25, 26, 27]), ...seen("14.32", [28, 29])])).toMatchObject([{ seconds: 14.32, readings: 6 }]);
    expect(stoppedClocks([...seen("7.74", [15, 16, 17, 18]), ...seen("0:07.741", [19, 20])])).toMatchObject([{ seconds: 7.741, decimals: 3 }]);
  });

  it("offers one of two readings that each miss another end", () => {
    expect(stoppedClocks([...seen("7.74", [15, 16, 17, 18]), ...seen("7.41", [19, 20, 21])]).map(({ seconds }) => seconds)).toEqual([7.74]);
  });

  it("puts a clock with a dot before digits without one", () => {
    const bare = seen("1862", [12, 13, 14, 15, 16], 0.9, 0.2);
    expect(stoppedClocks([...bare, ...seen("6.36", [12, 13, 14, 15], 0.9, 0.8)]).map(({ seconds }) => seconds)).toEqual([6.36, 18.62]);
  });

  it("leaves out digits that were there before that much time had passed", () => {
    expect(stoppedClocks(seen("5.74", [11, 12, 13, 16, 17, 18]), 10)).toEqual([]);
    expect(stoppedClocks(seen("5.74", [16, 17, 18]), 10)).toHaveLength(1);
  });

  it("offers three times at most", () => {
    const many = ["5.11", "6.22", "7.33", "8.44", "9.55"].flatMap((text, at) => seen(text, [12, 13, 14], 0.9, at / 5));
    expect(stoppedClocks(many)).toHaveLength(3);
  });

  it("does not believe a time that cannot have passed yet", () => {
    expect(stoppedClocks(seen("88.61", [6, 7, 8]), 2)).toEqual([]);
    expect(stoppedClocks(seen("6.36", [8.5, 9, 10]), 2)).toHaveLength(1);
  });
});
