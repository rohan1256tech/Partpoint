import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { auditLogs, productVariants } from '../src/db/schema.js';
import { pricingProblems, unitPriceFor } from '../src/modules/catalog/pricing.js';
import { api, catalogProduct, createTestApp, resetDb, signIn, type TestContext } from './helpers.js';

// ---------------------------------------------------------------- pure pricing rules

describe('bulk pricing', () => {
  const v = { pricePaise: 10_000, mrpPaise: 12_000, minOrderQty: 1, slabs: [{ minQty: 10, pricePaise: 9_000 }, { minQty: 50, pricePaise: 8_000 }] };

  it('picks the best slab reached', () => {
    expect(unitPriceFor(v, 1)).toBe(10_000);
    expect(unitPriceFor(v, 9)).toBe(10_000);
    expect(unitPriceFor(v, 10)).toBe(9_000);
    expect(unitPriceFor(v, 49)).toBe(9_000);
    expect(unitPriceFor(v, 500)).toBe(8_000);
  });

  it('does not depend on slab order', () => {
    expect(unitPriceFor({ ...v, slabs: [...v.slabs].reverse() }, 60)).toBe(8_000);
  });

  it('accepts consistent pricing', () => {
    expect(pricingProblems(v)).toEqual([]);
  });

  it('rejects inconsistent pricing', () => {
    expect(pricingProblems({ ...v, pricePaise: 13_000 })).toContain('The points cannot be higher than the list points');
    expect(pricingProblems({ ...v, slabs: [{ minQty: 10, pricePaise: 10_000 }] })[0]).toMatch(/must be lower/);
    expect(pricingProblems({ ...v, slabs: [{ minQty: 10, pricePaise: 9_000 }, { minQty: 20, pricePaise: 9_500 }] })[0]).toMatch(/must be lower/);
    expect(pricingProblems({ ...v, minOrderQty: 10, slabs: [{ minQty: 10, pricePaise: 9_000 }] })[0]).toMatch(/minimum order/);
    expect(pricingProblems({ ...v, slabs: [{ minQty: 10, pricePaise: 9_000 }, { minQty: 10, pricePaise: 8_000 }] })[0]).toMatch(/Duplicate/);
  });
});

// ---------------------------------------------------------------- API

let t: TestContext;
let http: ReturnType<typeof api>;
let admin: string;
let shop: { id: string; token: string }; // the wholesaler the products belong to
let catId: string; // "Mobile Spare Parts" > "Displays"
let displaysId: string;
let brandId: string;

beforeEach(async () => {
  t = await createTestApp();
  await resetDb(t.db);
  http = api(t);
  admin = (await signIn(t, 'admin')).token;
  shop = await signIn(t, 'wholesaler', { name: 'Lamington Mobile Hub' });
  catId = (await http.post('/v1/admin/categories', admin, { name: 'Mobile Spare Parts' })).json().id;
  displaysId = (await http.post('/v1/admin/categories', admin, { name: 'Displays', parentId: catId })).json().id;
  brandId = (await http.post('/v1/admin/brands', admin, { name: 'Voltix' })).json().id;
});
afterEach(async () => {
  await t.close();
});

const productBody = (over: Record<string, unknown> = {}) => ({
  wholesalerId: shop.id,
  categoryId: displaysId,
  brandId,
  name: 'Display for Galaxy A15',
  partNumber: 'DSP-A15-OLED',
  hsnCode: '85177900',
  gstRateBps: 1800,
  variants: [
    { name: 'Black', mrpPaise: 45_000, pricePaise: 38_000, slabs: [{ minQty: 10, pricePaise: 35_000 }] },
    { name: 'With frame', mrpPaise: 220_000, pricePaise: 180_000 },
  ],
  ...over,
});

async function liveProduct(over: Record<string, unknown> = {}) {
  return (await catalogProduct(http, admin, productBody(over))).productId;
}

describe('taxonomy', () => {
  it('serves an active two-level category tree and brands', async () => {
    const buyer = (await signIn(t, 'retailer')).token;
    const res = await http.get('/v1/categories', buyer);
    expect(res.statusCode).toBe(200);
    expect(res.json().items).toMatchObject([
      { name: 'Mobile Spare Parts', slug: 'mobile-spare-parts', children: [{ name: 'Displays', slug: 'displays' }] },
    ]);
    expect((await http.get('/v1/brands', buyer)).json().items).toMatchObject([{ name: 'Voltix', slug: 'voltix' }]);
  });

  it('reflects admin changes immediately (cache is cleared on write)', async () => {
    const buyer = (await signIn(t, 'retailer')).token;
    await http.get('/v1/categories', buyer); // warm the cache
    await http.patch(`/v1/admin/categories/${displaysId}`, admin, { isActive: false });
    expect((await http.get('/v1/categories', buyer)).json().items[0].children).toEqual([]);
  });

  it('allows only one level of nesting', async () => {
    const res = await http.post('/v1/admin/categories', admin, { name: 'Too Deep', parentId: displaysId });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('CATEGORY_DEPTH');
  });

  it('rejects duplicate slugs', async () => {
    const res = await http.post('/v1/admin/brands', admin, { name: 'VOLTIX' });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('SLUG_TAKEN');
  });

  it('is admin-only to change', async () => {
    const wholesaler = (await signIn(t, 'wholesaler')).token;
    expect((await http.post('/v1/admin/categories', wholesaler, { name: 'X' })).statusCode).toBe(403);
  });
});

describe('the admin catalog', () => {
  it('creates a draft that buyers cannot see until it is published', async () => {
    const buyer = (await signIn(t, 'retailer')).token;

    const created = await http.post(
      '/v1/admin/products',
      admin,
      productBody({
        variants: [
          { name: 'Black', mrpPaise: 45_000, pricePaise: 38_000, stockQty: 120 },
          { name: 'With frame', mrpPaise: 220_000, pricePaise: 180_000, stockQty: 30 },
        ],
      }),
    );
    expect(created.statusCode).toBe(201);
    const p = created.json();
    expect(p).toMatchObject({ status: 'draft', category: { name: 'Displays' }, brand: { name: 'Voltix' } });
    expect(p.variants[0]).toMatchObject({ name: 'Black', pricePaise: 38_000, stockQty: 120, pendingChange: null });

    expect((await http.get(`/v1/products/${p.id}`, buyer)).statusCode).toBe(404);
    expect((await http.get('/v1/products', buyer)).json().items).toHaveLength(0);
    // Shops compete: a wholesaler never browses the others' products or prices.
    expect((await http.get('/v1/products', shop.token)).json().code).toBe('WRONG_APP');

    await http.post(`/v1/admin/products/${p.id}/publish`, admin);
    const list = (await http.get('/v1/products', buyer)).json();
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({
      name: 'Display for Galaxy A15',
      brandName: 'Voltix',
      categoryName: 'Displays',
      minPricePaise: 38_000,
      mrpPaise: 45_000,
      totalStock: 150,
      statusReason: null,
      shop: { id: shop.id, name: 'Lamington Mobile Hub' },
    });
    const detail = (await http.get(`/v1/products/${p.id}`, buyer)).json();
    expect(detail.variants[0]).toMatchObject({ stockQty: 120 });
  });

  it('is only for the admin', async () => {
    const w = (await signIn(t, 'wholesaler')).token;
    const retailer = (await signIn(t, 'retailer')).token;
    expect((await http.post('/v1/admin/products', w, productBody())).statusCode).toBe(403);
    expect((await http.post('/v1/admin/products', retailer, productBody())).statusCode).toBe(403);
    const id = await liveProduct();
    expect((await http.patch(`/v1/admin/products/${id}`, w, { name: 'Hijacked' })).statusCode).toBe(403);
  });

  it('validates pricing on create and on variant updates', async () => {
    const bad = await http.post('/v1/admin/products', admin, productBody({ variants: [{ name: 'X', mrpPaise: 100, pricePaise: 200 }] }));
    expect(bad.statusCode).toBe(400);
    expect(bad.json().code).toBe('INVALID_PRICING');

    const p = (await http.post('/v1/admin/products', admin, productBody())).json();
    const variantId = p.variants.find((v: { name: string }) => v.name === 'Black').id;
    const notCheaper = await http.patch(`/v1/admin/products/variants/${variantId}`, admin, {
      slabs: [{ minQty: 10, pricePaise: 39_000 }],
    });
    expect(notCheaper.statusCode).toBe(400);

    const ok = await http.patch(`/v1/admin/products/variants/${variantId}`, admin, {
      slabs: [
        { minQty: 10, pricePaise: 36_000 },
        { minQty: 100, pricePaise: 33_000 },
      ],
    });
    expect(ok.statusCode).toBe(200);
    const v = ok.json().variants.find((x: { id: string }) => x.id === variantId);
    expect(v).toMatchObject({ slabs: [{ minQty: 10 }, { minQty: 100 }] });
  });

  it('rejects unsupported GST rates and malformed HSN codes', async () => {
    expect((await http.post('/v1/admin/products', admin, productBody({ gstRateBps: 1500 }))).statusCode).toBe(400);
    expect((await http.post('/v1/admin/products', admin, productBody({ hsnCode: '12345' }))).statusCode).toBe(400);
  });

  it('cannot publish without an active variant', async () => {
    const p = (await http.post('/v1/admin/products', admin, productBody())).json();
    for (const v of p.variants) await http.patch(`/v1/admin/products/variants/${v.id}`, admin, { isActive: false });
    const res = await http.post(`/v1/admin/products/${p.id}/publish`, admin);
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('NO_ACTIVE_VARIANT');
  });

  it('hides a product with a note and audits catalog changes', async () => {
    const buyer = (await signIn(t, 'retailer')).token;
    const id = await liveProduct();
    const hidden = await http.post(`/v1/admin/products/${id}/hide`, admin, { reason: 'Wrong compatibility list' });
    expect(hidden.json()).toMatchObject({ status: 'hidden', statusReason: 'Wrong compatibility list' });
    expect((await http.get(`/v1/products/${id}`, buyer)).statusCode).toBe(404);
    expect((await http.post(`/v1/admin/products/${id}/publish`, admin)).json()).toMatchObject({ status: 'active', statusReason: null });

    const actions = (await t.db.select().from(auditLogs).where(eq(auditLogs.entityId, id))).map((a) => a.action);
    expect(actions.sort()).toEqual(['product.create', 'product.hide', 'product.publish', 'product.publish']);
  });

  it('lists every product with filters, and publishes only a product that has a shop', async () => {
    const w2 = await signIn(t, 'wholesaler');
    await liveProduct({ variants: [{ name: 'Std', mrpPaise: 100, pricePaise: 90, stockQty: 7 }] });
    const draft = (await http.post('/v1/admin/products', admin, productBody({ name: 'Draft thing', wholesalerId: undefined }))).json();

    const names = async (qs: string) => (await http.get(`/v1/admin/products${qs}`, admin)).json().items.map((p: { name: string }) => p.name);
    expect(await names('')).toHaveLength(2);
    expect(await names('?status=draft')).toEqual(['Draft thing']);
    expect(await names(`?wholesalerId=${shop.id}`)).toEqual(['Display for Galaxy A15']);
    expect(await names('?stock=out')).toEqual(['Draft thing']);

    expect((await http.post(`/v1/admin/products/${draft.id}/publish`, admin)).json().code).toBe('NO_SHOP');
    expect((await http.patch(`/v1/admin/products/${draft.id}`, admin, { wholesalerId: w2.id })).statusCode).toBe(200);
    expect((await http.post(`/v1/admin/products/${draft.id}/publish`, admin)).statusCode).toBe(200);
    expect((await http.patch(`/v1/admin/products/${draft.id}`, admin, { wholesalerId: shop.id })).json().code).toBe('SHOP_FIXED');
  });

  it('issues upload URLs for category images', async () => {
    const res = await http.post('/v1/admin/uploads', admin, { kind: 'categories', contentType: 'image/webp', sizeBytes: 5000 });
    expect(res.statusCode).toBe(200);
    const { objectKey } = res.json();
    expect(objectKey).toMatch(/^categories\/[0-9a-f-]{36}\.webp$/);
    const cat = await http.patch(`/v1/admin/categories/${catId}`, admin, { imageKey: objectKey });
    expect(cat.json().imageKey).toBe(objectKey);
    const listed = (await http.get('/v1/admin/categories', admin)).json().items.find((c: { id: string }) => c.id === catId);
    expect(listed.imageUrl).toBe(`https://img.test/${objectKey}`);
    expect((await http.patch(`/v1/admin/categories/${catId}`, admin, { imageKey: 'products/x.webp' })).statusCode).toBe(400);
  });
});

describe('a wholesaler’s own products', () => {
  const add = (over: Record<string, unknown> = {}, token = shop.token) =>
    http.post('/v1/wholesaler/products', token, productBody({ wholesalerId: undefined, ...over }));

  it('waits for approval; the admin can correct it, publish it or say why not', async () => {
    await http.put('/v1/me/push-token', shop.token, { token: 'wholesaler-device-token-0001' });
    const buyer = (await signIn(t, 'retailer')).token;
    const mine = await add();
    expect(mine.statusCode, mine.body).toBe(201);
    const p = mine.json();
    expect(p).toMatchObject({ status: 'pending', shop: { id: shop.id } });
    expect((await http.get(`/v1/products/${p.id}`, buyer)).statusCode).toBe(404);
    expect((await http.get('/v1/admin/attention', admin)).json().pendingProducts).toBe(1);

    const rejected = await http.post(`/v1/admin/products/${p.id}/reject`, admin, { reason: 'Add a clear photo' });
    expect(rejected.json()).toMatchObject({ status: 'blocked', statusReason: 'Add a clear photo' });
    // Corrected by the shop: waiting again, then edited and published by the admin.
    const fixed = await http.patch(`/v1/wholesaler/products/${p.id}`, shop.token, { description: 'OLED, with tools' });
    expect(fixed.json()).toMatchObject({ status: 'pending', statusReason: null });
    await http.patch(`/v1/admin/products/${p.id}`, admin, { name: 'Galaxy A15 display (OLED)' });
    await http.post(`/v1/admin/products/${p.id}/publish`, admin);
    expect((await http.get(`/v1/products/${p.id}`, buyer)).json().name).toBe('Galaxy A15 display (OLED)');
    await t.pushes();
    expect(t.push.titlesFor('wholesaler-device-token-0001')).toHaveLength(2);

    // Once published, its details are the admin's.
    expect((await http.patch(`/v1/wholesaler/products/${p.id}`, shop.token, { name: 'Other' })).json().code).toBe('ASK_ADMIN');
    expect((await http.post(`/v1/admin/products/${p.id}/reject`, admin, { reason: 'x' })).json().code).toBe('NOT_PENDING');
  });

  it('belongs to one approved wholesaler: no other shop can see or change it', async () => {
    const other = (await signIn(t, 'wholesaler')).token;
    const p = (await add()).json();
    expect((await http.get(`/v1/wholesaler/products/${p.id}`, other)).statusCode).toBe(404);
    expect((await http.patch(`/v1/wholesaler/products/${p.id}`, other, { name: 'Taken' })).statusCode).toBe(404);
    expect((await http.patch(`/v1/wholesaler/products/variants/${p.variants[0].id}`, other, { stockQty: 1 })).statusCode).toBe(404);
    expect((await http.get('/v1/wholesaler/products', other)).json().items).toEqual([]);
    expect((await http.get('/v1/wholesaler/products?q=galaxy', shop.token)).json().items).toHaveLength(1);
    // A body naming another shop does not put the product there.
    const sneaky = await add({ name: 'Sneaky', wholesalerId: shop.id }, other);
    if (sneaky.statusCode === 201) expect(sneaky.json().shop.id).not.toBe(shop.id);

    const pending = (await signIn(t, 'wholesaler', { status: 'pending' })).token;
    expect((await add({}, pending)).json().code).toBe('ACCOUNT_PENDING');
    expect((await add({}, (await signIn(t, 'retailer')).token)).statusCode).toBe(403);
  });

  it('applies less stock at once, and more stock or a new price after approval', async () => {
    const { variantId } = await catalogProduct(http, admin, productBody({ variants: [{ name: 'Std', mrpPaise: 50_000, pricePaise: 40_000, stockQty: 10 }] }));
    const change = async (body: object) => {
      const res = await http.patch(`/v1/wholesaler/products/variants/${variantId}`, shop.token, body);
      expect(res.statusCode, res.body).toBe(200);
      return res.json().variants[0];
    };
    const waiting = async () => (await http.get('/v1/admin/stock-changes', admin)).json().items;
    const decide = (id: string, what: string, body: object = {}) => http.post(`/v1/admin/stock-changes/${id}/${what}`, admin, body);

    expect(await change({ stockQty: 4 })).toMatchObject({ stockQty: 4, pendingChange: null });
    expect(await change({ stockQty: 30 })).toMatchObject({ stockQty: 4, pendingChange: { addStock: 26 } });
    const [first] = await waiting();
    expect(await change({ pricePaise: 45_000 })).toMatchObject({ pricePaise: 40_000, pendingChange: { addStock: 26, newPricePaise: 45_000 } });
    // The admin still had the earlier request on screen: it cannot be approved any more.
    expect((await decide(first.id, 'approve')).json().code).toBe('CHANGE_NOT_WAITING');

    // 3 pieces sell while the request waits: they are not brought back by the approval.
    await t.db.update(productVariants).set({ stockQty: 1 }).where(eq(productVariants.id, variantId));
    const items = await waiting();
    expect(items).toHaveLength(1);
    const both = await Promise.all([decide(items[0].id, 'approve'), decide(items[0].id, 'approve')]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const [v] = await t.db.select().from(productVariants).where(eq(productVariants.id, variantId));
    expect(v).toMatchObject({ stockQty: 27, pricePaise: 45_000 });

    await change({ stockQty: 100 });
    const [last] = await waiting();
    expect((await http.post(`/v1/admin/stock-changes/${last.id}/approve`, shop.token, {})).statusCode).toBe(403);
    expect((await decide(last.id, 'reject')).statusCode).toBe(400); // reason required
    expect((await decide(last.id, 'reject', { reason: 'Send the purchase bill' })).statusCode).toBe(200);
    expect((await http.get('/v1/wholesaler/products/changes?status=done', shop.token)).json().items[0]).toMatchObject({
      status: 'rejected',
      reason: 'Send the purchase bill',
    });
    expect((await http.patch(`/v1/wholesaler/products/variants/${variantId}`, shop.token, { pricePaise: 60_000 })).json().code).toBe('INVALID_PRICING');
  });
});

describe('product images', () => {
  it('uploads directly to storage, then attaches after checking the object', async () => {
    const id = await liveProduct();

    const url = await http.post(`/v1/admin/products/${id}/images/upload-url`, admin, {
      contentType: 'image/webp',
      sizeBytes: 25_000,
    });
    expect(url.statusCode).toBe(200);
    const { objectKey, upload } = url.json();
    expect(objectKey).toMatch(new RegExp(`^products/${id}/[0-9a-f-]{36}\\.webp$`));
    expect(upload.headers).toEqual({ 'content-type': 'image/webp', 'content-length': '25000' });

    const early = await http.post(`/v1/admin/products/${id}/images`, admin, { objectKey });
    expect(early.statusCode).toBe(400);
    expect(early.json().code).toBe('IMAGE_NOT_UPLOADED');

    t.storage.put(objectKey, 25_000);
    const attached = await http.post(`/v1/admin/products/${id}/images`, admin, { objectKey });
    expect(attached.statusCode).toBe(201);
    expect(attached.json().images).toEqual([{ id: expect.any(String), url: `https://img.test/${objectKey}`, sortOrder: 0 }]);

    const buyer = (await signIn(t, 'retailer')).token;
    expect((await http.get('/v1/products', buyer)).json().items[0].thumbnailUrl).toBe(`https://img.test/${objectKey}`);

    const imageId = attached.json().images[0].id;
    expect((await http.del(`/v1/admin/products/${id}/images/${imageId}`, admin)).json().images).toEqual([]);
  });

  it('only accepts WebP up to 1 MB', async () => {
    const id = await liveProduct();
    const upload = (body: object) => http.post(`/v1/admin/products/${id}/images/upload-url`, admin, body);
    expect((await upload({ contentType: 'image/jpeg', sizeBytes: 10 })).statusCode).toBe(400);
    expect((await upload({ contentType: 'image/webp', sizeBytes: 2_000_000 })).statusCode).toBe(400);

    // An object that turns out not to be WebP (client ignored the signed headers) is refused.
    const { objectKey } = (await upload({ contentType: 'image/webp', sizeBytes: 10 })).json();
    t.storage.put(objectKey, 10, 'image/png');
    expect((await http.post(`/v1/admin/products/${id}/images`, admin, { objectKey })).json().code).toBe('INVALID_IMAGE');
  });

  it('refuses to attach a key that belongs to another product', async () => {
    const a = await liveProduct();
    const b = await liveProduct({ name: 'Battery for Redmi Note 12' });
    const { objectKey } = (
      await http.post(`/v1/admin/products/${a}/images/upload-url`, admin, { contentType: 'image/webp', sizeBytes: 10 })
    ).json();
    t.storage.put(objectKey, 10);
    const res = await http.post(`/v1/admin/products/${b}/images`, admin, { objectKey });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('INVALID_IMAGE_KEY');
  });

  it('returns 503 when image storage is not configured', async () => {
    const bare = await createTestApp({}, { realStorage: true });
    try {
      const a = (await signIn(bare, 'admin')).token;
      const cat = (await api(bare).post('/v1/admin/categories', a, { name: `Cat ${Math.random()}` })).json().id;
      const p = (await api(bare).post('/v1/admin/products', a, productBody({ categoryId: cat, brandId: null, wholesalerId: undefined }))).json();
      const res = await api(bare).post(`/v1/admin/products/${p.id}/images/upload-url`, a, {
        contentType: 'image/webp',
        sizeBytes: 10,
      });
      expect(res.statusCode).toBe(503);
      expect(res.json().code).toBe('STORAGE_NOT_CONFIGURED');
    } finally {
      await bare.close();
    }
  });
});

describe('browsing', () => {
  it('searches by name, part number and brand, and filters by parent category', async () => {
    const buyer = (await signIn(t, 'retailer')).token;
    await liveProduct();
    const batteriesId = (await http.post('/v1/admin/categories', admin, { name: 'Batteries' })).json().id;
    await liveProduct({ name: 'Battery for Redmi Note 12', partNumber: 'BAT-RN12', categoryId: batteriesId, brandId: null });

    const names = async (qs: string) =>
      (await http.get(`/v1/products?${qs}`, buyer)).json().items.map((p: { name: string }) => p.name);

    expect(await names('q=galaxy')).toEqual(['Display for Galaxy A15']);
    expect(await names('q=bat-rn')).toEqual(['Battery for Redmi Note 12']);
    expect(await names('q=voltix')).toEqual(['Display for Galaxy A15']);
    expect(await names(`categoryId=${catId}`)).toEqual(['Display for Galaxy A15']); // via subcategory
    expect(await names(`categoryId=${batteriesId}`)).toEqual(['Battery for Redmi Note 12']);
    expect(await names(`brandId=${brandId}`)).toHaveLength(1);
    // LIKE wildcards are matched literally.
    expect(await names('q=%25%25')).toEqual([]);
  });

  it('paginates with a cursor', async () => {
    const buyer = (await signIn(t, 'retailer')).token;
    for (const n of ['A', 'B', 'C']) await liveProduct({ name: `Part ${n}` });
    const p1 = (await http.get('/v1/products?limit=2', buyer)).json();
    const p2 = (await http.get(`/v1/products?limit=2&cursor=${p1.nextCursor}`, buyer)).json();
    expect([...p1.items, ...p2.items].map((p: { name: string }) => p.name)).toEqual(['Part C', 'Part B', 'Part A']);
    expect(p2.nextCursor).toBeNull();
  });

  it('hides inactive variants and products without any', async () => {
    const buyer = (await signIn(t, 'retailer')).token;
    const { productId: id, variantIds } = await catalogProduct(http, admin, productBody());
    await http.patch(`/v1/admin/products/variants/${variantIds[0]}`, admin, { isActive: false });
    expect((await http.get(`/v1/products/${id}`, buyer)).json().variants).toHaveLength(1);

    await http.patch(`/v1/admin/products/variants/${variantIds[1]}`, admin, { isActive: false });
    expect((await http.get(`/v1/products/${id}`, buyer)).statusCode).toBe(404);
  });

  it('shows out-of-stock products, and hides products in inactive categories', async () => {
    const buyer = (await signIn(t, 'retailer')).token;
    const id = await liveProduct();
    expect((await http.get(`/v1/products/${id}`, buyer)).json().variants[0].stockQty).toBe(0);

    await http.patch(`/v1/admin/categories/${catId}`, admin, { isActive: false }); // parent of the product's category
    expect((await http.get('/v1/products', buyer)).json().items).toHaveLength(0);
  });

  it('requires an approved business account', async () => {
    const pending = (await signIn(t, 'retailer', { status: 'pending' })).token;
    const delivery = (await signIn(t, 'delivery')).token;
    expect((await http.get('/v1/products', pending)).statusCode).toBe(403);
    expect((await http.get('/v1/products', delivery)).statusCode).toBe(403);
    expect((await http.get('/v1/products')).statusCode).toBe(401);
  });
});
