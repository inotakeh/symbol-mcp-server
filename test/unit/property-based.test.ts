/**
 * Property-based tests (fast-check): rules that must hold for every input, where the other unit
 * tests check chosen examples. Each property runs on 100 generated inputs (fast-check's default).
 * When one fails, fast-check shrinks the input to the smallest one that still fails and prints it
 * with the seed, so the run can be replayed. Every special character is built from its code point,
 * so this file contains none of them (test/unit/no-raw-control-chars.test.ts).
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { Uint64String } from '../../src/client/schemas.js';
import {
  base32AddressToHex,
  bytesToHex,
  classifyAccountId,
  decodeBase32,
  encodeBase32,
  hexAddressToBase32,
  hexToBytes,
  isValidBase32Address,
  isValidHexAddress,
  networkIdentifierOfAddress,
  publicKeyToAddress,
} from '../../src/domain/address.js';
import { formatAmount, groupThousands } from '../../src/domain/amount.js';
import { epochEndHeight, epochStartHeight, heightToEpoch } from '../../src/domain/epoch.js';
import { diffKeys, normalizeKeys } from '../../src/domain/harvesterwatch.js';
import { shrinkChunkBlocks, splitHeightRange } from '../../src/domain/harvesting.js';
import {
  formatScaled,
  multiplyAndRound,
  parseDecimalString,
  roundScaled,
  trimFraction,
} from '../../src/domain/price.js';
import { quoteUntrusted } from '../../src/domain/quote.js';
import { cleanUntrusted, sanitizeUntrusted } from '../../src/domain/sanitize.js';
import { compareVersions, decodeVersion } from '../../src/domain/version.js';

/** The largest uint64, 2^64 - 1. */
const MAX_UINT64 = (1n << 64n) - 1n;
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

const digits = (minLength: number, maxLength: number) =>
  fc.string({ unit: fc.constantFrom(...'0123456789'), minLength, maxLength });
/** 64 hex characters in either case, as a caller may write a public key. */
const publicKeyHex = fc.string({
  unit: fc.constantFrom(...'0123456789abcdefABCDEF'),
  minLength: 64,
  maxLength: 64,
});
const networkIdentifier = fc.constantFrom(104, 152);

const cp = (...codePoints: number[]) => String.fromCodePoint(...codePoints);
/** One UTF-16 code unit, which may be half of a surrogate pair. */
const unit = (codeUnit: number) => String.fromCharCode(codeUnit);

/**
 * A character of text written by others: any code point (lone surrogates included), and more often
 * one the cleaning is about.
 */
const untrustedCharacter = fc.oneof(
  fc.constantFrom(
    // Tabs and line breaks: TAB, LF, VT, FF, CR, NEL, line and paragraph separator.
    cp(0x09),
    cp(0x0a),
    cp(0x0b),
    cp(0x0c),
    cp(0x0d),
    cp(0x85),
    cp(0x2028),
    cp(0x2029),
    // Controls: NUL, ESC, DEL, CSI.
    cp(0x00),
    cp(0x1b),
    cp(0x7f),
    cp(0x9b),
    // Format characters: soft hyphen, zero-width space and joiner, bidi marks, override and
    // isolate, BOM.
    cp(0xad),
    cp(0x200b),
    cp(0x200d),
    cp(0x200e),
    cp(0x202e),
    cp(0x2066),
    cp(0xfeff),
    // The tag block, unassigned code points included.
    cp(0xe0000),
    cp(0xe0001),
    cp(0xe0041),
    cp(0xe007f),
    // Surrogate halves.
    unit(0xd800),
    unit(0xdbff),
    unit(0xdc00),
    unit(0xdfff),
    // Kept as they are: spaces of other kinds and a variation selector.
    cp(0xa0),
    cp(0x3000),
    cp(0xfe0f),
    // Ordinary text, quotes and backslashes included.
    ' ',
    '"',
    '\\',
    'a',
    'Z',
    '7',
    cp(0x3042),
    cp(0x1f600),
  ),
  fc.integer({ min: 0, max: 0x10ffff }).map((codePoint) => cp(codePoint)),
);
const untrustedText = fc.string({ unit: untrustedCharacter, maxLength: 80 });

/** What the cleaning removes (DESIGN-BRIEF §2-8): Cc, Cf, Cs, Zl, Zp and the tag block. */
const UNSAFE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\u{E0000}-\u{E007F}]/u;
/** What it turns into a space instead: tabs and line breaks. */
const BREAK = /[\t\n\v\f\r\x85\p{Zl}\p{Zp}]/u;

describe('addresses (src/domain/address.ts)', () => {
  it('base32 gives back every byte string it encodes', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 64 }), (bytes) => {
        const text = encodeBase32(bytes);
        expect(text).toMatch(/^[A-Z2-7]*$/);
        expect(text).toHaveLength(Math.ceil((bytes.length * 8) / 5));
        expect(decodeBase32(text)).toEqual(bytes);
        expect(decodeBase32(text.toLowerCase())).toEqual(bytes);
      }),
    );
  });

  it('hex gives back every byte string it encodes, written in upper case and read in either', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 64 }), (bytes) => {
        const hex = bytesToHex(bytes);
        expect(hex).toMatch(/^[0-9A-F]*$/);
        expect(hex).toHaveLength(bytes.length * 2);
        expect(hexToBytes(hex)).toEqual(bytes);
        expect(hexToBytes(hex.toLowerCase())).toEqual(bytes);
      }),
    );
  });

  it('derives from any public key a valid address of the given network, in both forms', () => {
    fc.assert(
      fc.property(publicKeyHex, fc.integer({ min: 0, max: 255 }), (publicKey, network) => {
        const address = publicKeyToAddress(publicKey, network);
        expect(address).toMatch(/^[A-Z2-7]{39}$/);
        expect(isValidBase32Address(address)).toBe(true);
        expect(networkIdentifierOfAddress(address)).toBe(network);
        expect(publicKeyToAddress(publicKey.toUpperCase(), network)).toBe(address);
        const hex = base32AddressToHex(address);
        expect(isValidHexAddress(hex)).toBe(true);
        expect(hexAddressToBase32(hex)).toBe(address);
      }),
    );
  });

  it('accepts a valid address pretty-printed, in lower case or with spaces around it', () => {
    fc.assert(
      fc.property(publicKeyHex, networkIdentifier, fc.boolean(), (publicKey, network, lower) => {
        const address = publicKeyToAddress(publicKey, network);
        const grouped = address.match(/.{1,6}/g)?.join('-') ?? address;
        const written = ` ${lower ? grouped.toLowerCase() : grouped} `;
        expect(isValidBase32Address(written)).toBe(true);
        expect(base32AddressToHex(written)).toBe(base32AddressToHex(address));
      }),
    );
  });

  it('accepts one spelling only: the 3 unused bits of the last character must be zero', () => {
    fc.assert(
      fc.property(
        publicKeyHex,
        networkIdentifier,
        fc.integer({ min: 1, max: 7 }),
        (publicKey, network, unusedBits) => {
          const address = publicKeyToAddress(publicKey, network);
          const last = BASE32_ALPHABET.indexOf(address.slice(-1));
          expect(last & 7).toBe(0);
          const variant = `${address.slice(0, -1)}${BASE32_ALPHABET.charAt(last | unusedBits)}`;
          // The same 24 bytes written another way, which is refused.
          expect(base32AddressToHex(variant)).toBe(base32AddressToHex(address));
          expect(isValidBase32Address(variant)).toBe(false);
        },
      ),
    );
  });

  it('takes a public key or an address for what it is, also where a namespace name would fit', () => {
    fc.assert(
      fc.property(publicKeyHex, networkIdentifier, (publicKey, network) => {
        const address = publicKeyToAddress(publicKey, network);
        // In lower case, all three are also valid namespace names (DESIGN-BRIEF §5, rule 1).
        expect(classifyAccountId(publicKey.toLowerCase())).toEqual({
          kind: 'publicKey',
          canonical: publicKey.toUpperCase(),
        });
        expect(classifyAccountId(base32AddressToHex(address).toLowerCase())).toEqual({
          kind: 'hexAddress',
          canonical: address,
        });
        expect(classifyAccountId(address.toLowerCase())).toEqual({
          kind: 'address',
          canonical: address,
        });
      }),
    );
  });
});

describe('amounts (src/domain/amount.ts)', () => {
  it('formats a raw amount without losing a digit', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: MAX_UINT64 }),
        fc.integer({ min: 0, max: 18 }),
        (raw, divisibility) => {
          const text = formatAmount(raw, divisibility);
          const [whole = '', fraction = ''] = text.split('.');
          expect(fraction).toHaveLength(divisibility);
          expect(BigInt(`${whole}${fraction}`)).toBe(raw);
          expect(formatAmount(raw.toString(), divisibility)).toBe(text);
        },
      ),
    );
  });

  it('groups thousands as the regular expression it replaced did, adding only commas', () => {
    const lookahead = /\B(?=(\d{3})+(?!\d))/g;
    fc.assert(
      fc.property(
        fc.boolean(),
        digits(1, 60),
        fc.option(digits(1, 20), { nil: undefined }),
        (negative, whole, fraction) => {
          const sign = negative ? '-' : '';
          const tail = fraction === undefined ? '' : `.${fraction}`;
          const grouped = groupThousands(`${sign}${whole}${tail}`);
          expect(grouped).toBe(`${sign}${whole.replace(lookahead, ',')}${tail}`);
          expect(grouped.replaceAll(',', '')).toBe(`${sign}${whole}${tail}`);
        },
      ),
    );
  });
});

describe('prices and holdings values (src/domain/price.ts)', () => {
  it('reads a plain decimal exactly, in a normal form that reads back the same', () => {
    fc.assert(
      fc.property(
        digits(1, 15),
        fc.option(digits(1, 12), { nil: undefined }),
        (whole, fraction) => {
          const written = fraction === undefined ? whole : `${whole}.${fraction}`;
          fc.pre(/[1-9]/.test(written)); // zero is refused (price.test.ts)
          const price = parseDecimalString(written);
          const writtenDecimals = fraction?.length ?? 0;
          expect(price.scaled * 10n ** BigInt(writtenDecimals - price.decimals)).toBe(
            BigInt(`${whole}${fraction ?? ''}`),
          );
          expect(price.normalized).toBe(formatScaled(price.scaled, price.decimals));
          expect(price.normalized).not.toMatch(/^0\d|\.\d*0$/);
          expect(parseDecimalString(price.normalized)).toEqual(price);
        },
      ),
    );
  });

  it('rounds half up to the nearest multiple, and pads with zeros when digits are added', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: 10n ** 30n }),
        fc.integer({ min: 0, max: 24 }),
        fc.integer({ min: 0, max: 24 }),
        (value, fromDecimals, toDecimals) => {
          const rounded = roundScaled(value, fromDecimals, toDecimals);
          if (toDecimals >= fromDecimals) {
            expect(rounded).toBe(value * 10n ** BigInt(toDecimals - fromDecimals));
            return;
          }
          // rounded x unit is the multiple of unit nearest to value, and a tie goes up.
          const unit = 10n ** BigInt(fromDecimals - toDecimals);
          const twiceDistance = 2n * (rounded * unit - value);
          expect(-unit < twiceDistance && twiceDistance <= unit).toBe(true);
        },
      ),
    );
  });

  it('drops trailing fractional zeros and nothing else, as the regular expression it replaced', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: 10n ** 40n }),
        fc.integer({ min: 0, max: 30 }),
        (scaled, decimals) => {
          const text = formatScaled(scaled, decimals);
          const trimmed = trimFraction(text);
          expect(trimmed).toBe(decimals === 0 ? text : text.replace(/0+$/, '').replace(/\.$/, ''));
          const [whole = '', fraction = ''] = trimmed.split('.');
          expect(BigInt(`${whole}${fraction.padEnd(decimals, '0')}`)).toBe(scaled);
        },
      ),
    );
  });

  it('keeps every digit of balance x price, and never shows a non-zero holding as 0', () => {
    const unitPrice = fc
      .record({
        scaled: fc.bigInt({ min: 1n, max: 10n ** 20n }),
        decimals: fc.integer({ min: 0, max: 12 }),
      })
      .map(({ scaled, decimals }) => formatScaled(scaled, decimals));
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: MAX_UINT64 }),
        fc.integer({ min: 0, max: 6 }),
        unitPrice,
        fc.integer({ min: 0, max: 12 }),
        (balanceRaw, divisibility, priceText, decimals) => {
          const price = parseDecimalString(priceText);
          const raw = balanceRaw * price.scaled;
          const exactDecimals = divisibility + price.decimals;
          const value = multiplyAndRound(balanceRaw, divisibility, price, {
            decimals,
            source: 'caller',
          });
          expect(value.exact).toBe(formatScaled(raw, exactDecimals));
          expect(value.amount).toMatch(/[1-9]/);
          if (value.roundingDecimals === null) {
            expect(value.decimalsSource).toBe('rounds_to_zero');
            expect(value.amount).toBe(trimFraction(value.exact));
          } else {
            expect(value.amount).toBe(
              formatScaled(roundScaled(raw, exactDecimals, decimals), decimals),
            );
          }
        },
      ),
    );
  });
});

describe('untrusted text (src/domain/sanitize.ts, src/domain/quote.ts)', () => {
  it('cleans any text to one capped line of visible text that a second cleaning keeps', () => {
    fc.assert(
      fc.property(untrustedText, fc.integer({ min: 1, max: 100 }), (value, maxLength) => {
        const text = sanitizeUntrusted(value, maxLength);
        expect(UNSAFE.test(text)).toBe(false);
        expect(text).not.toMatch(/^ | $| {2}/);
        expect(text.length).toBeLessThanOrEqual(maxLength + 1); // + the ellipsis of a cut
        expect(sanitizeUntrusted(text, Number.MAX_SAFE_INTEGER)).toBe(text);
      }),
    );
  });

  it('counts as removed exactly the unsafe characters that are not tabs or line breaks', () => {
    fc.assert(
      fc.property(untrustedText, (value) => {
        const unsafe = [...value].filter((ch) => UNSAFE.test(ch) && !BREAK.test(ch));
        expect(cleanUntrusted(value).removed).toBe(unsafe.length);
      }),
    );
  });

  it('quotes cleaned text as a string literal that ends where the quote ends', () => {
    fc.assert(
      fc.property(untrustedText, (value) => {
        const cleaned = sanitizeUntrusted(value);
        const quoted = quoteUntrusted(cleaned);
        expect(quoted.startsWith('"') && quoted.endsWith('"')).toBe(true);
        expect(JSON.parse(quoted)).toBe(cleaned);
      }),
    );
  });
});

describe('heights and epochs (src/domain/epoch.ts)', () => {
  it('puts every height inside the height range of its epoch', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10 ** 12 }),
        fc.integer({ min: 1, max: 100_000 }),
        (height, grouping) => {
          const epoch = heightToEpoch(height, grouping);
          expect(epochStartHeight(epoch, grouping)).toBeLessThanOrEqual(height);
          expect(epochEndHeight(epoch, grouping)).toBeGreaterThanOrEqual(height);
        },
      ),
    );
  });

  it('leaves no gap and no overlap between one epoch and the next', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10_000_000 }),
        fc.integer({ min: 1, max: 100_000 }),
        (epoch, grouping) => {
          expect(epochStartHeight(epoch + 1, grouping)).toBe(epochEndHeight(epoch, grouping) + 1);
        },
      ),
    );
  });
});

describe('node versions (src/domain/version.ts)', () => {
  it('orders decoded versions as their packed integers', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 0xffffffff }),
        fc.integer({ min: 0, max: 0xffffffff }),
        (a, b) => {
          expect(compareVersions(decodeVersion(a), decodeVersion(b))).toBe(Math.sign(a - b));
        },
      ),
    );
  });
});

describe('uint64 strings from the node (src/client/schemas.ts)', () => {
  it('accepts every uint64, also with leading zeros up to 20 digits', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: MAX_UINT64 }),
        fc.integer({ min: 1, max: 20 }),
        (value, width) => {
          const text = value.toString();
          expect(Uint64String.safeParse(text).success).toBe(true);
          expect(Uint64String.safeParse(text.padStart(width, '0')).success).toBe(true);
        },
      ),
    );
  });

  it('refuses a number above 2^64 - 1, and a uint64 written with more than 20 digits', () => {
    fc.assert(
      fc.property(fc.bigInt({ min: MAX_UINT64 + 1n, max: 10n ** 40n }), (value) => {
        expect(Uint64String.safeParse(value.toString()).success).toBe(false);
      }),
    );
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: MAX_UINT64 }),
        fc.integer({ min: 21, max: 400 }),
        (value, width) => {
          expect(Uint64String.safeParse(value.toString().padStart(width, '0')).success).toBe(false);
        },
      ),
    );
  });

  it('refuses any text that is not made of ASCII digits only', () => {
    fc.assert(
      fc.property(
        untrustedText.filter((text) => !/^\d+$/.test(text)),
        (text) => {
          expect(Uint64String.safeParse(text).success).toBe(false);
        },
      ),
    );
  });
});

describe('harvest income chunks (src/domain/harvesting.ts)', () => {
  it('splits a height range into chunks in order, with no gap, no overlap and none too long', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10_000_000 }),
        fc.integer({ min: 1, max: 300_000 }),
        fc.integer({ min: 1, max: 200 }),
        fc.nat(),
        (fromHeight, chunkBlocks, count, extra) => {
          // count - 1 full chunks, then one of 1 to chunkBlocks heights.
          const heights = (count - 1) * chunkBlocks + 1 + (extra % chunkBlocks);
          const toHeight = fromHeight + heights - 1;
          const ranges = splitHeightRange(fromHeight, toHeight, chunkBlocks);
          expect(ranges).toHaveLength(count);
          expect(ranges[0]?.fromHeight).toBe(fromHeight);
          expect(ranges.at(-1)?.toHeight).toBe(toHeight);
          for (const [i, range] of ranges.entries()) {
            const length = range.toHeight - range.fromHeight + 1;
            const next = ranges[i + 1];
            if (next === undefined) {
              expect(length).toBeGreaterThanOrEqual(1);
              expect(length).toBeLessThanOrEqual(chunkBlocks);
            } else {
              expect(length).toBe(chunkBlocks);
              expect(next.fromHeight).toBe(range.toHeight + 1);
            }
          }
        },
      ),
    );
  });

  it('halves a chunk that timed out down to the minimum, in as few retries as halving takes', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10_000_000 }),
        fc.integer({ min: 1, max: 1_000_000 }),
        (lengthBlocks, minChunkBlocks) => {
          const next = shrinkChunkBlocks(lengthBlocks, minChunkBlocks);
          if (lengthBlocks <= minChunkBlocks) {
            expect(next).toBeNull();
          } else {
            expect(next).toBeGreaterThanOrEqual(Math.max(minChunkBlocks, lengthBlocks / 2));
            expect(next).toBeLessThan(lengthBlocks);
          }
          // One call per halving that a chunk above the minimum still needs, then the null one.
          let calls = 0;
          for (let length: number | null = lengthBlocks; length !== null; calls += 1) {
            length = shrinkChunkBlocks(length, minChunkBlocks);
          }
          let halvings = 0;
          while (minChunkBlocks * 2 ** halvings < lengthBlocks) halvings += 1;
          expect(calls).toBe(halvings + 1);
        },
      ),
    );
  });
});

describe('harvester comparison (src/domain/harvesterwatch.ts)', () => {
  it('accounts for every key of both snapshots as added, removed or unchanged', () => {
    const snapshots = fc
      .uniqueArray(
        publicKeyHex.map((key) => key.toUpperCase()),
        { minLength: 1, maxLength: 12 },
      )
      .chain((pool) =>
        fc.tuple(
          fc.array(fc.constantFrom(...pool), { maxLength: 20 }),
          fc.array(fc.constantFrom(...pool), { maxLength: 20 }),
        ),
      );
    fc.assert(
      fc.property(snapshots, ([previous, current]) => {
        const before = normalizeKeys(previous);
        const now = normalizeKeys(current);
        // A list may repeat a key, or write it in lower case or with spaces around it.
        const diff = diffKeys(
          previous.map((key) => key.toLowerCase()),
          current.map((key) => ` ${key} `),
        );
        expect(diff.added).toEqual(now.filter((key) => !before.includes(key)));
        expect(diff.removed).toEqual(before.filter((key) => !now.includes(key)));
        expect(diff.unchangedCount + diff.added.length).toBe(now.length);
        expect(diff.unchangedCount + diff.removed.length).toBe(before.length);
      }),
    );
  });
});
