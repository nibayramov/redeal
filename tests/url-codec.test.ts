import { describe, expect, test } from "bun:test";
import { KNOWN_LOCATIONS } from "../frontend/features/search/location-dict";
import {
	COMPACT_PARAM,
	decodeCompactToken,
	encodeFilterParams,
	readUrlSearchParams,
} from "../frontend/features/search/url-codec";

describe("url-codec", () => {
	test("encodes all-default params to empty string", () => {
		const params = new URLSearchParams({
			location: "__all__",
			threshold: "10",
			sort: "disc",
			listingType: "sale",
			limit: "50",
			offset: "0",
		});
		expect(encodeFilterParams(params)).toBe("");
		expect(encodeFilterParams(new URLSearchParams())).toBe("");
	});

	test("round-trips the example URL into <= 24 char URL-safe token", () => {
		const params = new URLSearchParams({
			location: "baki/nizami-metrosu",
			threshold: "1",
			sort: "disc",
			maxPrice: "300000",
			minArea: "50",
			maxArea: "100",
			minRooms: "2",
			notLastFloor: "true",
			listingType: "sale",
			limit: "50",
			offset: "0",
		});

		const token = encodeFilterParams(params);
		expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
		expect(token.length).toBeLessThanOrEqual(24);

		const decoded = decodeCompactToken(token);
		expect(decoded).not.toBeNull();
		expect(decoded?.get("location")).toBe("baki/nizami-metrosu");
		expect(decoded?.get("threshold")).toBe("1");
		expect(decoded?.get("sort")).toBe("disc");
		expect(decoded?.get("listingType")).toBe("sale");
		expect(decoded?.get("maxPrice")).toBe("300000");
		expect(decoded?.get("minArea")).toBe("50");
		expect(decoded?.get("maxArea")).toBe("100");
		expect(decoded?.get("minRooms")).toBe("2");
		expect(decoded?.get("notLastFloor")).toBe("true");
		expect(decoded?.has("limit")).toBe(false);
		expect(decoded?.has("offset")).toBe(false);
	});

	test("round-trips all 12 numeric fields across integer, k-scaled, 1-decimal, multi-decimal, and >2^31 values", () => {
		const params = new URLSearchParams({
			minPrice: "0",
			maxPrice: "5000000",
			minPriceSqm: "1000",
			maxPriceSqm: "50000",
			minArea: "75.5",
			maxArea: "75.25",
			minRooms: "1",
			maxRooms: "5",
			minFloor: "2",
			maxFloor: "19",
			minTotalFloors: "3",
			maxTotalFloors: "3000000000",
		});

		const token = encodeFilterParams(params);
		const decoded = decodeCompactToken(token);
		expect(decoded).not.toBeNull();
		for (const [key, val] of params.entries()) {
			expect(decoded?.get(key)).toBe(val);
		}
	});

	test("round-trips all 5 booleans individually and combined", () => {
		const booleans = [
			"hasRepair",
			"hasDocument",
			"hasMortgage",
			"isUrgent",
			"notLastFloor",
		] as const;

		for (const key of booleans) {
			const params = new URLSearchParams({ [key]: "true" });
			const decoded = decodeCompactToken(encodeFilterParams(params));
			expect(decoded?.get(key)).toBe("true");
			for (const other of booleans) {
				if (other !== key) expect(decoded?.has(other)).toBe(false);
			}
		}

		const allParams = new URLSearchParams(
			Object.fromEntries(booleans.map((k) => [k, "true"])),
		);
		const decodedAll = decodeCompactToken(encodeFilterParams(allParams));
		for (const key of booleans) {
			expect(decodedAll?.get(key)).toBe("true");
		}
	});

	test("round-trips all enum combinations", () => {
		const sorts = [
			"disc",
			"drops",
			"new",
			"price-asc",
			"price-desc",
			"area",
			"ppsm",
		] as const;
		const categories = ["", "new", "old", "house"] as const;
		const mortgages = ["", "false", "true"] as const;

		for (const sort of sorts) {
			for (const listingType of ["sale", "rent"] as const) {
				for (const category of categories) {
					for (const hasActiveMortgage of mortgages) {
						const params = new URLSearchParams({ sort, listingType });
						if (category) params.set("category", category);
						if (hasActiveMortgage) {
							params.set("hasActiveMortgage", hasActiveMortgage);
						}

						const token = encodeFilterParams(params);
						if (
							sort === "disc" &&
							listingType === "sale" &&
							!category &&
							!hasActiveMortgage
						) {
							expect(token).toBe("");
							continue;
						}
						const decoded = decodeCompactToken(token);
						expect(decoded?.get("sort")).toBe(sort);
						expect(decoded?.get("listingType")).toBe(listingType);
						expect(decoded?.get("category") ?? "").toBe(category);
						expect(decoded?.get("hasActiveMortgage") ?? "").toBe(
							hasActiveMortgage,
						);
					}
				}
			}
		}
	});

	test("round-trips single, plain, UTF-8 raw, and multi-locations", () => {
		const singleCases = [
			"baki/nizami-metrosu",
			"baki/yasamal",
			"nerimanov",
			"Yasamal",
			"Nərimanov",
			"baki/sabuncu/bakixanov",
		];

		for (const loc of singleCases) {
			const decoded = decodeCompactToken(
				encodeFilterParams(new URLSearchParams({ location: loc })),
			);
			expect(decoded?.get("location")).toBe(loc);
		}

		for (const count of [2, 5, 20]) {
			const locs = Array.from({ length: count }, (_, i) =>
				i % 3 === 0 ? `baki/loc-${i}-metrosu` : `baki/area-${i}`,
			);
			const joined = locs.join(",");
			const decoded = decodeCompactToken(
				encodeFilterParams(new URLSearchParams({ location: joined })),
			);
			expect(decoded?.get("location")).toBe(joined);
		}
	});

	test("round-trips ASCII and Unicode descriptionSearch", () => {
		for (const desc of ["corner", "kupça təmirli", "ремонт 120м²"]) {
			const decoded = decodeCompactToken(
				encodeFilterParams(new URLSearchParams({ descriptionSearch: desc })),
			);
			expect(decoded?.get("descriptionSearch")).toBe(desc);
		}
	});

	test("rejects corrupted, truncated, bad-version, and non-zero-padded tokens", () => {
		expect(decodeCompactToken("")).toBeNull();
		expect(decodeCompactToken("not valid base64!")).toBeNull();
		expect(decodeCompactToken("A")).toBeNull();

		const valid = encodeFilterParams(
			new URLSearchParams({ location: "baki/yasamal", maxPrice: "150000" }),
		);
		// Truncated
		expect(decodeCompactToken(valid.slice(0, 4))).toBeNull();
		// Appended extra byte
		expect(decodeCompactToken(`${valid}AA`)).toBeNull();

		// Wrong version (0 instead of 1 in top 3 bits)
		expect(decodeCompactToken("AAAA")).toBeNull();

		// Non-zero trailing padding bits: threshold=1 only uses 3+6+7 = 16 bits -> 2 bytes exact.
		// Add a boolean bit? Let's craft a token with 15 bits used (1 padding bit) and flip it.
		// Version=1 (3b) + mask=0x10 (6b) + threshold=1 (7b) = 16 bits (0 pad bits).
		// Version=1 (3b) + mask=0x04 (6b) + boolMask=0x10 (5b) = 14 bits (2 pad bits at LSB of byte 1).
		const boolToken = encodeFilterParams(
			new URLSearchParams({ hasRepair: "true" }),
		);
		const bin = atob(boolToken.replace(/-/g, "+").replace(/_/g, "/"));
		const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
		bytes[1] = (bytes[1] ?? 0) | 0x01; // corrupt padding bit
		const corruptedPad = btoa(String.fromCharCode(...bytes))
			.replace(/\+/g, "-")
			.replace(/\//g, "_")
			.replace(/=+$/, "");
		expect(decodeCompactToken(corruptedPad)).toBeNull();

		// readUrlSearchParams returns empty URLSearchParams without throwing on corrupt ?f=
		const res = readUrlSearchParams(`?${COMPACT_PARAM}=invalid!!`);
		expect(Array.from(res.entries())).toEqual([]);
	});

	test("readUrlSearchParams expands ?f= and passes through legacy query params", () => {
		const token = encodeFilterParams(
			new URLSearchParams({ location: "baki/yasamal", minPrice: "50000" }),
		);
		const fromCompact = readUrlSearchParams(`?${COMPACT_PARAM}=${token}`);
		expect(fromCompact.get("location")).toBe("baki/yasamal");
		expect(fromCompact.get("minPrice")).toBe("50000");

		const fromLegacy = readUrlSearchParams(
			"?location=baki/yasamal&minPrice=50000&notLastFloor=true",
		);
		expect(fromLegacy.get("location")).toBe("baki/yasamal");
		expect(fromLegacy.get("minPrice")).toBe("50000");
		expect(fromLegacy.get("notLastFloor")).toBe("true");
	});

	test("v2 compresses 4 known locations from 60 chars to <= 22 chars without leaking slug text", () => {
		const params = new URLSearchParams({
			location:
				"baki/genclik,baki/nerimanov,baki/28-may,baki/neriman-nerimanov",
			threshold: "1",
			maxPrice: "300000",
			minArea: "50",
			maxArea: "100",
			minRooms: "2",
			notLastFloor: "true",
		});

		const token = encodeFilterParams(params);
		expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
		expect(token.length).toBeLessThanOrEqual(22);
		expect(token).not.toContain("NERIMANOV");

		const decoded = decodeCompactToken(token);
		expect(decoded).not.toBeNull();
		expect(decoded?.get("location")).toBe(
			"baki/genclik,baki/nerimanov,baki/28-may,baki/neriman-nerimanov",
		);
		expect(decoded?.get("threshold")).toBe("1");
		expect(decoded?.get("maxPrice")).toBe("300000");
		expect(decoded?.get("minArea")).toBe("50");
		expect(decoded?.get("maxArea")).toBe("100");
		expect(decoded?.get("minRooms")).toBe("2");
		expect(decoded?.get("notLastFloor")).toBe("true");
	});

	test("remains backwards-compatible with v1 tokens", () => {
		const v1Token =
			"O0CQ4whoRZBSJNERIMANOVQzkUhgDCRNERIMANkNERIMANOVAhTgawCDIZAC";
		const decoded = decodeCompactToken(v1Token);
		expect(decoded).not.toBeNull();
		expect(decoded?.get("location")).toBe(
			"baki/genclik,baki/nerimanov,baki/28-may,baki/neriman-nerimanov",
		);
		expect(decoded?.get("threshold")).toBe("1");
		expect(decoded?.get("maxPrice")).toBe("300000");
		expect(decoded?.get("minArea")).toBe("50");
		expect(decoded?.get("maxArea")).toBe("100");
		expect(decoded?.get("minRooms")).toBe("2");
		expect(decoded?.get("notLastFloor")).toBe("true");
	});

	test("LZ77 fallback compresses repeated substrings across unknown and mixed locations", () => {
		const locs = [
			"baki/nerimanov",
			"baki/unknown-nerimanov-north",
			"baki/unknown-nerimanov-south",
			"baki/unknown-nerimanov-north-metrosu",
			"Nərimanov",
		];
		const joined = locs.join(",");
		const token = encodeFilterParams(new URLSearchParams({ location: joined }));
		const decoded = decodeCompactToken(token);
		expect(decoded?.get("location")).toBe(joined);
		// Uncompressed slug bodies alone would be ~85+ chars; dict + LZ77 should stay well under 65
		expect(token.length).toBeLessThan(65);
	});

	test("KNOWN_LOCATIONS dictionary has no duplicate slugs", () => {
		expect(new Set(KNOWN_LOCATIONS).size).toBe(KNOWN_LOCATIONS.length);
	});
});
