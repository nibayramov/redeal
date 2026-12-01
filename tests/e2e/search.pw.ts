import { expect, test } from "@playwright/test";
import { cheaperDeal, deal, mockApi, trendData } from "./fixtures";

test.beforeEach(async ({ page }) => {
	await mockApi(page);
	await page.goto("/");
	await expect(page.locator(".product-card")).toHaveCount(1);
});

test("advanced filters toggle and clear", async ({ page }) => {
	const advanced = page.getByRole("button", { name: /advanced filters/i });
	await advanced.click();
	await expect(advanced).toHaveAttribute("aria-expanded", "true");

	await page.locator("#minPrice").fill("100000");
	await page.getByRole("button", { name: /clear filters/i }).click();
	await expect(page.locator("#minPrice")).toHaveValue("");
});

test("location selector updates search params", async ({ page }) => {
	const searchUrls: string[] = [];
	await page.unroute("**/api/deals/undervalued**");
	await page.route("**/api/deals/undervalued**", async (route) => {
		searchUrls.push(route.request().url());
		await route.fulfill({
			json: {
				location: "__all__",
				threshold_pct: 10,
				limit: 200,
				offset: 0,
				count: 1,
				total: 1,
				data: [deal],
			},
		});
	});

	const location = page.getByRole("combobox", { name: "Location" });
	await location.click();
	await page.getByRole("option", { name: "Yasamal" }).click();
	await expect
		.poll(() => searchUrls.at(-1) ?? "")
		.toContain("location=Yasamal");

	await page.getByRole("option", { name: "All locations" }).click();
	await expect
		.poll(() => searchUrls.at(-1) ?? "")
		.toContain("location=__all__");
});

test("threshold slider updates label and search params", async ({ page }) => {
	const searchUrls: string[] = [];
	await page.unroute("**/api/deals/undervalued**");
	await page.route("**/api/deals/undervalued**", async (route) => {
		searchUrls.push(route.request().url());
		await route.fulfill({
			json: {
				location: "__all__",
				threshold_pct: 10,
				limit: 200,
				offset: 0,
				count: 1,
				total: 1,
				data: [deal],
			},
		});
	});

	await page.locator("#discount-threshold").fill("0");
	await expect(page.getByText("All", { exact: true })).toBeVisible();
	await expect.poll(() => searchUrls.at(-1) ?? "").toContain("threshold=0");

	await page.locator("#discount-threshold").fill("20");
	await expect(page.getByText("20%", { exact: true })).toBeVisible();
	await expect.poll(() => searchUrls.at(-1) ?? "").toContain("threshold=20");
});

test("advanced filters update params and removable chips", async ({ page }) => {
	const searchUrls: string[] = [];
	await page.unroute("**/api/deals/undervalued**");
	await page.route("**/api/deals/undervalued**", async (route) => {
		searchUrls.push(route.request().url());
		await route.fulfill({
			json: {
				location: "__all__",
				threshold_pct: 10,
				limit: 200,
				offset: 0,
				count: 1,
				total: 1,
				data: [deal],
			},
		});
	});

	await page.getByRole("button", { name: /advanced filters/i }).click();
	await page.locator("#minPrice").fill("100000");
	await page.locator("#maxPrice").fill("130000");

	await expect.poll(() => searchUrls.at(-1) ?? "").toContain("minPrice=100000");
	await expect.poll(() => searchUrls.at(-1) ?? "").toContain("maxPrice=130000");
	await expect(page.getByText("Min ₼: 100000")).toBeVisible();

	await page
		.getByText("Min ₼: 100000")
		.getByRole("button", { name: "Remove filter" })
		.click();
	await expect(page.locator("#minPrice")).toHaveValue("");
	await expect
		.poll(() => searchUrls.at(-1) ?? "")
		.not.toContain("minPrice=100000");
});

test("advanced filters cover category, mortgage, description, and booleans", async ({
	page,
}) => {
	const searchUrls: string[] = [];
	await page.unroute("**/api/deals/undervalued**");
	await page.route("**/api/deals/undervalued**", async (route) => {
		searchUrls.push(route.request().url());
		await route.fulfill({
			json: {
				location: "__all__",
				threshold_pct: 10,
				limit: 200,
				offset: 0,
				count: 1,
				total: 1,
				data: [deal],
			},
		});
	});

	await page.getByRole("button", { name: /advanced filters/i }).click();
	await page.getByLabel("Category").selectOption("new");
	await page.getByLabel("Active mortgage").selectOption("true");
	await page.getByLabel("Keyword").fill("corner");
	await page.getByText("Has document").click();
	await page.getByText("Urgent only").click();

	await expect.poll(() => searchUrls.at(-1) ?? "").toContain("category=new");
	await expect
		.poll(() => searchUrls.at(-1) ?? "")
		.toContain("hasActiveMortgage=true");
	await expect
		.poll(() => searchUrls.at(-1) ?? "")
		.toContain("descriptionSearch=corner");
	await expect
		.poll(() => searchUrls.at(-1) ?? "")
		.toContain("hasDocument=true");
	await expect.poll(() => searchUrls.at(-1) ?? "").toContain("isUrgent=true");
	await expect(page.getByText("Category: New build")).toBeVisible();
	await expect(page.getByText("Active mortgage: Yes")).toBeVisible();

	await page.getByRole("button", { name: /clear filters/i }).click();
	await expect(page.getByLabel("Keyword")).toHaveValue("");
	await expect
		.poll(() => searchUrls.at(-1) ?? "")
		.not.toContain("category=new");
});

test("sort selection updates API params and persists", async ({ page }) => {
	const searchUrls: string[] = [];
	await page.unroute("**/api/deals/undervalued**");
	await page.route("**/api/deals/undervalued**", async (route) => {
		const url = route.request().url();
		searchUrls.push(url);
		const data = url.includes("sort=price-asc")
			? [cheaperDeal, deal]
			: [deal, cheaperDeal];
		await route.fulfill({
			json: {
				location: "__all__",
				threshold_pct: 10,
				limit: 200,
				offset: 0,
				count: 2,
				total: 2,
				data,
			},
		});
	});

	await page.getByLabel("Sort by").selectOption("price-asc");
	await expect.poll(() => searchUrls.at(-1) ?? "").toContain("sort=price-asc");
	await expect(page.locator(".product-card").first()).toContainText("₼ 90,000");

	await page.reload();
	await expect(page.getByLabel("Sort by")).toHaveValue("price-asc");
});

test("trend panel renders and updates for selected location", async ({
	page,
}) => {
	const trendUrls: string[] = [];
	await page.unroute("**/api/deals/trend**");
	await page.route("**/api/deals/trend**", async (route) => {
		const url = route.request().url();
		trendUrls.push(url);
		const location = new URL(url).searchParams.get("location") ?? "Yasamal";
		await route.fulfill({ json: { location, data: trendData } });
	});

	await page.getByRole("combobox", { name: "Location" }).click();
	await page.getByRole("option", { name: "Yasamal" }).click();
	await expect.poll(() => trendUrls.at(-1) ?? "").toContain("location=Yasamal");
	await expect(page.getByText(/Avg ₼\/m² trend/)).toBeVisible();
	await expect(page.getByText("₼ 2,000/m²")).toBeVisible();
	await expect(page.getByText("+11.1% vs 3w ago")).toBeVisible();
});

test("trend failure leaves search results usable", async ({ page }) => {
	const trendUrls: string[] = [];
	await page.unroute("**/api/deals/trend**");
	await page.route("**/api/deals/trend**", async (route) => {
		trendUrls.push(route.request().url());
		await route.fulfill({ status: 500, json: { error: "failed" } });
	});

	await page.getByRole("combobox", { name: "Location" }).click();
	await page.getByRole("option", { name: "Yasamal" }).click();

	await expect.poll(() => trendUrls.at(-1) ?? "").toContain("location=Yasamal");
	await expect(page.getByText("₼ 2,000/m²")).toHaveCount(0);
	await expect(page.locator(".product-card")).toHaveCount(1);
});

test("compact URL encodes filters, survives reload without localStorage, and accepts legacy URLs", async ({
	page,
}) => {
	const searchUrls: string[] = [];
	await page.unroute("**/api/deals/locations");
	await page.route("**/api/deals/locations", async (route) => {
		await route.fulfill({
			json: { data: ["baki/yasamal", "baki/nizami-metrosu"] },
		});
	});
	await page.unroute("**/api/deals/undervalued**");
	await page.route("**/api/deals/undervalued**", async (route) => {
		searchUrls.push(route.request().url());
		await route.fulfill({
			json: {
				location: "__all__",
				threshold_pct: 1,
				limit: 200,
				offset: 0,
				count: 1,
				total: 1,
				data: [deal],
			},
		});
	});

	await page.goto("/");
	await expect(page.locator(".product-card")).toHaveCount(1);

	await page.getByRole("combobox", { name: "Location" }).click();
	await page.getByRole("option", { name: "baki/nizami-metrosu" }).click();
	await page.locator("#discount-threshold").fill("1");
	await page.getByRole("button", { name: /advanced filters/i }).click();
	await page.locator("#maxPrice").fill("300000");
	await page.locator("#minArea").fill("50");
	await page.locator("#maxArea").fill("100");
	await page.locator("#minRooms").fill("2");
	await page.getByText("Not last floor").click();
	await page.getByLabel("Sort by").selectOption("price-asc");

	await expect
		.poll(() => {
			const u = new URL(page.url());
			return u.searchParams.get("f") ?? "";
		})
		.not.toBe("");

	const compactUrl = new URL(page.url());
	expect(compactUrl.searchParams.has("maxPrice")).toBe(false);
	expect(compactUrl.searchParams.has("notLastFloor")).toBe(false);
	expect(compactUrl.searchParams.get("f")?.length ?? 99).toBeLessThanOrEqual(
		26,
	);

	// Clear localStorage to prove reload restores purely from ?f=...
	await page.evaluate(() => localStorage.clear());
	searchUrls.length = 0;

	await page.reload();
	await expect(page.locator(".product-card")).toHaveCount(1);
	await expect(page.locator("#maxPrice")).toHaveValue("300000");
	await expect(page.locator("#minArea")).toHaveValue("50");
	await expect(page.locator("#maxArea")).toHaveValue("100");
	await expect(page.locator("#minRooms")).toHaveValue("2");
	await expect(page.locator("#notLastFloor")).toBeChecked();
	await expect(page.getByLabel("Sort by")).toHaveValue("price-asc");
	await expect(page.locator("#discount-threshold")).toHaveValue("1");

	await expect.poll(() => searchUrls.length).toBeGreaterThan(0);
	const reloadApiParams = new URL(searchUrls[0] ?? "").searchParams;
	expect(reloadApiParams.get("location")).toBe("baki/nizami-metrosu");
	expect(reloadApiParams.get("maxPrice")).toBe("300000");
	expect(reloadApiParams.get("notLastFloor")).toBe("true");
	expect(reloadApiParams.get("sort")).toBe("price-asc");

	// Legacy query URL still restores filters and rewrites address bar to ?f=...
	await page.evaluate(() => localStorage.clear());
	await page.goto("/?location=baki/yasamal&maxPrice=300000&notLastFloor=true");
	await expect(page.locator(".product-card")).toHaveCount(1);
	await expect(page.locator("#maxPrice")).toHaveValue("300000");
	await expect(page.locator("#notLastFloor")).toBeChecked();
	await expect.poll(() => new URL(page.url()).searchParams.has("f")).toBe(true);
	expect(new URL(page.url()).searchParams.has("maxPrice")).toBe(false);
});
