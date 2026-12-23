import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { forbidden } from '../../lib/errors.js';
import { parse } from '../../lib/validate.js';
import type { Storage } from '../../lib/storage.js';
import { currentUser, type Authenticate } from '../../plugins/auth.js';
import {
  adminProductsQuery,
  brandCreate,
  brandUpdate,
  browseQuery,
  changesQuery,
  categoryCreate,
  categoryUpdate,
  idParams,
  imageParams,
  myProductsQuery,
  optionalReasonBody,
  ownerVariantUpdate,
  productCreate,
  productImageAttach,
  productImageUpload,
  productUpdate,
  reasonBody,
  shopsQuery,
  uploadRequest,
  variantInput,
  variantParams,
  variantUpdate,
} from './catalog.schemas.js';
import type { ProductsService } from './products.service.js';
import type { ShopsService } from './shops.service.js';
import type { TaxonomyService } from './taxonomy.service.js';

interface Deps {
  products: ProductsService;
  shops: ShopsService;
  taxonomy: TaxonomyService;
  storage: Storage;
  authenticate: Authenticate;
}

/** Mounted at /v1. Browsing for approved business users (and admins). */
export const catalogRoutes: FastifyPluginAsync<Deps> = async (app, { products, shops, taxonomy, authenticate }) => {
  app.addHook('preHandler', authenticate({ roles: ['retailer', 'wholesaler', 'admin'] }));

  app.get('/categories', async (_req, reply) => {
    void reply.header('cache-control', 'private, max-age=300');
    return { items: await taxonomy.categoryTree() };
  });

  app.get('/brands', async (_req, reply) => {
    void reply.header('cache-control', 'private, max-age=300');
    return { items: await taxonomy.activeBrands() };
  });

  // Shops compete, so a wholesaler sees only their own products, through /v1/wholesaler/products.
  const retailOnly = async (req: FastifyRequest) => {
    if (currentUser(req).role === 'wholesaler') throw forbidden('WRONG_APP', 'Use your shop screen to see products');
  };
  app.get('/shops', { preHandler: retailOnly }, async (req) => ({
    items: await shops.list(currentUser(req).id, parse(shopsQuery, req.query).q),
  }));
  app.get('/shops/:id', { preHandler: retailOnly }, async (req) => shops.get(currentUser(req).id, parse(idParams, req.params).id));

  app.get('/products', { preHandler: retailOnly }, async (req) => products.browse(parse(browseQuery, req.query)));

  app.get('/products/:id', { preHandler: retailOnly }, async (req) => products.getPublic(parse(idParams, req.params).id));
};

/** Mounted at /v1/wholesaler/products. The products in the wholesaler's own shop. */
export const wholesalerProductRoutes: FastifyPluginAsync<Deps> = async (app, { products, authenticate }) => {
  app.addHook('preHandler', authenticate({ roles: ['wholesaler'] }));
  const me = (req: FastifyRequest) => currentUser(req).id;
  const id = (req: FastifyRequest) => parse(idParams, req.params).id;

  app.get('/', async (req) => products.listMine(me(req), parse(myProductsQuery, req.query)));
  app.post('/', async (req, reply) =>
    reply.status(201).send(await products.createMine(me(req), parse(productCreate, req.body), req.ip)),
  );
  /** Stock and price updates the wholesaler asked for: waiting, or decided by the admin. */
  app.get('/changes', async (req) => ({ items: await products.listChanges(parse(changesQuery, req.query).status, me(req)) }));
  app.get('/:id', async (req) => products.getMine(me(req), id(req)));
  app.patch('/:id', async (req) => products.updateMine(me(req), id(req), parse(productUpdate, req.body), req.ip));
  app.post('/:id/variants', async (req, reply) =>
    reply.status(201).send(await products.addMyVariant(me(req), id(req), parse(variantInput, req.body))),
  );
  app.patch('/variants/:variantId', async (req) =>
    products.updateMyVariant(me(req), parse(variantParams, req.params).variantId, parse(ownerVariantUpdate, req.body), req.ip),
  );
  app.post('/:id/images/upload-url', async (req) =>
    products.myImageUploadUrl(me(req), id(req), parse(productImageUpload, req.body).sizeBytes),
  );
  app.post('/:id/images', async (req, reply) =>
    reply.status(201).send(await products.attachMyImage(me(req), id(req), parse(productImageAttach, req.body).objectKey)),
  );
  app.delete('/:id/images/:imageId', async (req) => {
    const p = parse(imageParams, req.params);
    return products.removeMyImage(me(req), p.id, p.imageId);
  });
};

/** Mounted at /v1/admin. Taxonomy, product moderation and admin image uploads. */
export const adminCatalogRoutes: FastifyPluginAsync<Deps> = async (
  app,
  { products, taxonomy, storage, authenticate },
) => {
  app.addHook('preHandler', authenticate({ roles: ['admin'] }));
  const adminId = (req: Parameters<typeof currentUser>[0]) => currentUser(req).id;

  // ---- categories
  app.get('/categories', async () => ({ items: await taxonomy.listAllCategories() }));
  app.post('/categories', async (req, reply) =>
    reply.status(201).send(await taxonomy.createCategory(adminId(req), parse(categoryCreate, req.body), req.ip)),
  );
  app.patch('/categories/:id', async (req) =>
    taxonomy.updateCategory(adminId(req), parse(idParams, req.params).id, parse(categoryUpdate, req.body), req.ip),
  );
  app.delete('/categories/:id', async (req, reply) => {
    await taxonomy.deleteCategory(adminId(req), parse(idParams, req.params).id, req.ip);
    return reply.status(204).send();
  });

  // ---- brands
  app.get('/brands', async () => ({ items: await taxonomy.listAllBrands() }));
  app.post('/brands', async (req, reply) =>
    reply.status(201).send(await taxonomy.createBrand(adminId(req), parse(brandCreate, req.body), req.ip)),
  );
  app.patch('/brands/:id', async (req) =>
    taxonomy.updateBrand(adminId(req), parse(idParams, req.params).id, parse(brandUpdate, req.body), req.ip),
  );
  app.delete('/brands/:id', async (req, reply) => {
    await taxonomy.deleteBrand(adminId(req), parse(idParams, req.params).id, req.ip);
    return reply.status(204).send();
  });

  // ---- products in every shop
  app.get('/products', async (req) => products.listAll(parse(adminProductsQuery, req.query)));
  app.post('/products', async (req, reply) =>
    reply.status(201).send(await products.create(adminId(req), parse(productCreate, req.body), req.ip)),
  );
  app.get('/products/:id', async (req) => products.getAny(parse(idParams, req.params).id));
  app.delete('/products/:id', async (req) => products.remove(adminId(req), parse(idParams, req.params).id, req.ip));
  app.patch('/products/:id', async (req) =>
    products.update(adminId(req), parse(idParams, req.params).id, parse(productUpdate, req.body), req.ip),
  );
  app.post('/products/:id/publish', async (req) =>
    products.setVisibility(adminId(req), parse(idParams, req.params).id, 'active', null, req.ip),
  );
  app.post('/products/:id/reject', async (req) =>
    products.reject(adminId(req), parse(idParams, req.params).id, parse(reasonBody, req.body).reason, req.ip),
  );

  // ---- stock and price updates asked for by wholesalers
  app.get('/stock-changes', async (req) => ({ items: await products.listChanges(parse(changesQuery, req.query).status) }));
  app.post('/stock-changes/:id/approve', async (req) =>
    products.decideChange(adminId(req), parse(idParams, req.params).id, true, null, req.ip),
  );
  app.post('/stock-changes/:id/reject', async (req) =>
    products.decideChange(adminId(req), parse(idParams, req.params).id, false, parse(reasonBody, req.body).reason, req.ip),
  );

  app.post('/products/:id/hide', async (req) => {
    const { reason } = parse(optionalReasonBody, req.body ?? {});
    return products.setVisibility(adminId(req), parse(idParams, req.params).id, 'hidden', reason ?? null, req.ip);
  });
  app.post('/products/:id/variants', async (req, reply) =>
    reply.status(201).send(await products.addVariant(parse(idParams, req.params).id, parse(variantInput, req.body))),
  );
  app.patch('/products/variants/:variantId', async (req) =>
    products.updateVariant(parse(variantParams, req.params).variantId, parse(variantUpdate, req.body)),
  );
  app.post('/products/:id/images/upload-url', async (req) => {
    const { sizeBytes } = parse(productImageUpload, req.body);
    return products.imageUploadUrl(parse(idParams, req.params).id, sizeBytes);
  });
  app.post('/products/:id/images', async (req, reply) => {
    const { objectKey } = parse(productImageAttach, req.body);
    return reply.status(201).send(await products.attachImage(parse(idParams, req.params).id, objectKey));
  });
  app.delete('/products/:id/images/:imageId', async (req) => {
    const { id, imageId } = parse(imageParams, req.params);
    return products.removeImage(id, imageId);
  });

  // ---- uploads (category images, brand logos, banners)
  app.post('/uploads', async (req) => {
    const { kind, contentType, sizeBytes } = parse(uploadRequest, req.body);
    const objectKey = `${kind}/${crypto.randomUUID()}.webp`;
    return { objectKey, upload: storage.presignUpload(objectKey, contentType, sizeBytes) };
  });
};
