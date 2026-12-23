import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  CloseButton,
  Divider,
  Drawer,
  FileButton,
  Group,
  Loader,
  NumberInput,
  Paper,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Text,
  Textarea,
  TextInput,
} from '@mantine/core';
import { IconEdit, IconPhotoUp, IconPlus, IconTrash } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { api, errorMessage } from '../../api/client';
import type { Brand, Category, Page, PresignedUpload, ProductDetail, UserListItem, Variant } from '../../api/types';
import { MoneyInput } from '../../components/MoneyInput';
import { ZoomImage } from '../../components/ZoomImage';
import { count, dateTime, rupees } from '../../lib/format';
import { toWebp } from '../../lib/image';
import { useAction } from '../../lib/mutations';
import { ConfirmDelete } from '../../components/ConfirmDelete';
import { changeText } from './changeText';
import { ProductStatusBadge } from './ProductsPage';


interface DetailsForm {
  wholesalerId: string | null;
  name: string;
  categoryId: string | null;
  brandId: string | null;
  partNumber: string;
  hsnCode: string;
  gstRateBps: number;
  description: string;
}

interface VariantForm {
  name: string;
  sku: string;
  mrpPaise: number | null;
  pricePaise: number | null;
  stockQty: number;
  minOrderQty: number;
  isActive: boolean;
  slabs: { minQty: number | null; pricePaise: number | null }[];
}

const emptyVariant = (): VariantForm => ({ name: '', sku: '', mrpPaise: null, pricePaise: null, stockQty: 0, minOrderQty: 1, isActive: true, slabs: [] });

/** Problems that stop a variant being saved; the server checks the same rules. */
function variantProblems(v: VariantForm): string[] {
  const out: string[] = [];
  if (!v.name.trim()) out.push('Give the variant a name, e.g. “Black” or “With frame”');
  if (!v.mrpPaise) out.push('Enter the list price');
  if (!v.pricePaise) out.push('Enter the price');
  if (v.mrpPaise && v.pricePaise && v.pricePaise > v.mrpPaise) out.push('The price cannot be higher than the list price');
  let prevQty = v.minOrderQty;
  let prevPrice = v.pricePaise ?? Infinity;
  for (const s of [...v.slabs].sort((a, b) => (a.minQty ?? 0) - (b.minQty ?? 0))) {
    if (!s.minQty || !s.pricePaise) {
      out.push('Fill in or remove the empty bulk offer row');
      break;
    }
    if (s.minQty <= prevQty) out.push(`Bulk quantity ${s.minQty} must be above ${prevQty}`);
    else if (s.pricePaise >= prevPrice) out.push(`Bulk price for ${s.minQty}+ must be lower than the one before it`);
    prevQty = s.minQty;
    prevPrice = s.pricePaise;
  }
  return out;
}

const variantBody = (v: VariantForm) => ({
  name: v.name.trim(),
  ...(v.sku.trim() ? { sku: v.sku.trim() } : {}),
  mrpPaise: v.mrpPaise,
  pricePaise: v.pricePaise,
  stockQty: v.stockQty,
  minOrderQty: v.minOrderQty,
  slabs: v.slabs.map((s) => ({ minQty: s.minQty, pricePaise: s.pricePaise })),
});

const detailsBody = (d: DetailsForm, editing: boolean) => ({
  ...(d.wholesalerId ? { wholesalerId: d.wholesalerId } : {}),
  name: d.name.trim(),
  categoryId: d.categoryId,
  brandId: d.brandId,
  gstRateBps: d.gstRateBps,
  ...(editing
    ? { partNumber: d.partNumber.trim() || null, hsnCode: d.hsnCode.trim() || null, description: d.description.trim() || null }
    : {
        ...(d.partNumber.trim() ? { partNumber: d.partNumber.trim() } : {}),
        ...(d.hsnCode.trim() ? { hsnCode: d.hsnCode.trim() } : {}),
        ...(d.description.trim() ? { description: d.description.trim() } : {}),
      }),
});

export function ProductEditor({
  productId,
  onOpen,
  onClose,
}: {
  productId: string | null;
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const isNew = productId === 'new';
  const detail = useQuery({
    queryKey: ['product', productId],
    queryFn: () => api.get<ProductDetail>(`/v1/admin/products/${productId}`),
    enabled: !!productId && !isNew,
  });
  const p = detail.data;
  return (
    <Drawer opened={!!productId} onClose={onClose} position="right" size="xl" title={isNew ? 'New product' : (p?.name ?? 'Product')}>
      {isNew ? (
        <NewProduct onCreated={onOpen} />
      ) : detail.error ? (
        <Alert color="red">{errorMessage(detail.error)}</Alert>
      ) : !p ? (
        <Loader />
      ) : (
        <EditProduct key={p.id} p={p} onDeleted={onClose} />
      )}
    </Drawer>
  );
}

// ------------------------------------------------------------------------------------- new

function NewProduct({ onCreated }: { onCreated: (id: string) => void }) {
  const [details, setDetails] = useState<DetailsForm>({
    wholesalerId: null,
    name: '',
    categoryId: null,
    brandId: null,
    partNumber: '',
    hsnCode: '',
    gstRateBps: 1800,
    description: '',
  });
  const [variants, setVariants] = useState<VariantForm[]>([emptyVariant()]);
  const [tried, setTried] = useState(false);
  const problems = [
    ...(details.wholesalerId ? [] : ['Choose the shop that sells it']),
    ...(details.name.trim() ? [] : ['Enter the product name']),
    ...(details.categoryId ? [] : ['Choose a category']),
    ...variants.flatMap((v, i) => variantProblems(v).map((m) => (variants.length > 1 ? `Variant ${i + 1}: ${m}` : m))),
  ];
  const create = useAction({
    run: () => api.post<ProductDetail>('/v1/admin/products', { ...detailsBody(details, false), variants: variants.map(variantBody) }),
    success: 'Product saved as a draft. Add photos, then publish it.',
    invalidate: [['products']],
    onDone: (p: ProductDetail) => onCreated(p.id),
  });

  return (
    <Stack>
      <DetailsFields value={details} onChange={setDetails} withShop />
      <Divider label="Variants" labelPosition="left" />
      <Text size="sm" c="dimmed">
        One row per option the retailer can choose: colour, quality, with or without frame, pack size. Prices are per piece.
      </Text>
      {variants.map((v, i) => (
        <Paper key={i} withBorder p="sm" radius="md">
          <Group justify="space-between" mb={4}>
            <Text size="sm" fw={600}>
              Variant {i + 1}
            </Text>
            {variants.length > 1 && <CloseButton aria-label="Remove variant" onClick={() => setVariants(variants.filter((_, j) => j !== i))} />}
          </Group>
          <VariantFields value={v} onChange={(nv) => setVariants(variants.map((x, j) => (j === i ? nv : x)))} />
        </Paper>
      ))}
      <Button variant="light" leftSection={<IconPlus size={16} />} w="fit-content" onClick={() => setVariants([...variants, emptyVariant()])}>
        Add another variant
      </Button>
      {tried && problems.length > 0 && (
        <Alert color="red" title="Before saving">
          {problems.map((m) => (
            <Text key={m} size="sm">
              • {m}
            </Text>
          ))}
        </Alert>
      )}
      <Group justify="flex-end">
        <Button
          loading={create.isPending}
          onClick={() => {
            setTried(true);
            if (problems.length === 0) create.mutate(undefined);
          }}
        >
          Save draft
        </Button>
      </Group>
    </Stack>
  );
}

// ------------------------------------------------------------------------------------- edit

function EditProduct({ p, onDeleted }: { p: ProductDetail; onDeleted: () => void }) {
  const invalidate = [['products'], ['product', p.id], ['attention']];
  const [details, setDetails] = useState<DetailsForm>({
    // A product stays in its shop; only one without a shop can be given one.
    wholesalerId: null,
    name: p.name,
    categoryId: p.category.id,
    brandId: p.brand?.id ?? null,
    partNumber: p.partNumber ?? '',
    hsnCode: p.hsnCode ?? '',
    gstRateBps: p.gstRateBps,
    description: p.description ?? '',
  });
  const [hideReason, setHideReason] = useState('');
  const save = useAction({
    run: () => api.patch<ProductDetail>(`/v1/admin/products/${p.id}`, detailsBody(details, true)),
    success: 'Product details saved',
    invalidate,
  });
  const visibility = useAction({
    run: (to: 'publish' | 'hide') => api.post<ProductDetail>(`/v1/admin/products/${p.id}/${to}`, to === 'hide' && hideReason.trim() ? { reason: hideReason.trim() } : {}),
    success: (_r: ProductDetail, to) => (to === 'publish' ? 'Live: retailers can see and order it' : 'Hidden from retailers'),
    invalidate,
    onDone: () => setHideReason(''),
  });
  const [rejectReason, setRejectReason] = useState('');
  const reject = useAction({
    run: () => api.post<ProductDetail>(`/v1/admin/products/${p.id}/reject`, { reason: rejectReason.trim() }),
    success: 'Sent back to the shop with your note',
    invalidate,
    onDone: () => setRejectReason(''),
  });
  const removeProduct = useAction({
    run: () => api.del<{ removed: boolean }>(`/v1/admin/products/${p.id}`),
    success: (r: { removed: boolean }) => (r.removed ? 'Product deleted' : 'Product deleted. It stays in past orders, hidden from everyone'),
    invalidate: [['products'], ['attention']],
    onDone: onDeleted,
  });
  const totalStock = p.variants.filter((v) => v.isActive).reduce((s, v) => s + v.stockQty, 0);

  return (
    <Stack>
      <Group justify="space-between">
        <Group gap="xs">
          <ProductStatusBadge status={p.status} />
          <Badge variant="light" color={totalStock > 0 ? 'teal' : 'red'}>
            {totalStock > 0 ? `${count(totalStock)} in stock` : 'Out of stock'}
          </Badge>
          {p.shop && (
            <Badge variant="light" color="blue">
              {p.shop.name}, {p.shop.city}
            </Badge>
          )}
          <Text size="xs" c="dimmed">
            Updated {dateTime(p.updatedAt)}
          </Text>
        </Group>
        {p.status === 'active' ? (
          <Group gap="xs">
            <TextInput size="xs" placeholder="Reason (optional)" value={hideReason} onChange={(e) => setHideReason(e.currentTarget.value)} w={180} />
            <Button size="xs" color="yellow" variant="light" onClick={() => visibility.mutate('hide')} loading={visibility.isPending}>
              Hide
            </Button>
          </Group>
        ) : (
          <Button size="xs" onClick={() => visibility.mutate('publish')} loading={visibility.isPending}>
            {p.status === 'pending' ? 'Approve and publish' : 'Publish'}
          </Button>
        )}
      </Group>
      {p.status === 'pending' && (
        <Alert color="orange" title="Waiting for your approval">
          <Text size="sm">Check the photos and details. You can correct anything below before publishing.</Text>
          <Group mt="xs" align="flex-end">
            <TextInput flex={1} size="xs" label="Or tell the shop what to fix" maxLength={500} value={rejectReason} onChange={(e) => setRejectReason(e.currentTarget.value)} />
            <Button size="xs" color="red" variant="light" disabled={!rejectReason.trim()} loading={reject.isPending} onClick={() => reject.mutate(undefined)}>
              Send back
            </Button>
          </Group>
        </Alert>
      )}
      {p.statusReason && p.status !== 'active' && <Alert color="yellow">{p.statusReason}</Alert>}

      <ImagesSection p={p} />

      <Divider label="Details" labelPosition="left" />
      <DetailsFields value={details} onChange={setDetails} withShop={!p.shop} />
      <Group justify="space-between">
        <ConfirmDelete what="this product" note="Retailers will no longer see it." onConfirm={() => removeProduct.mutate(undefined)} loading={removeProduct.isPending} />
        <Button variant="default" onClick={() => save.mutate(undefined)} loading={save.isPending} disabled={!details.name.trim() || !details.categoryId}>
          Save details
        </Button>
      </Group>

      <Divider label="Variants, prices and stock" labelPosition="left" />
      <VariantsSection p={p} />
    </Stack>
  );
}

function ImagesSection({ p }: { p: ProductDetail }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['product', p.id] });
    void qc.invalidateQueries({ queryKey: ['products'] });
  };
  const remove = useAction({
    run: (imageId: string) => api.del<ProductDetail>(`/v1/admin/products/${p.id}/images/${imageId}`),
    success: 'Photo removed',
    invalidate: [['product', p.id], ['products']],
  });

  async function add(files: File[]) {
    setBusy(true);
    setError(null);
    try {
      for (const file of files) {
        const webp = await toWebp(file);
        const { objectKey, upload } = await api.post<PresignedUpload>(`/v1/admin/products/${p.id}/images/upload-url`, {
          contentType: 'image/webp',
          sizeBytes: webp.size,
        });
        const { 'content-length': _len, ...headers } = upload.headers;
        const put = await fetch(upload.url, { method: 'PUT', headers, body: webp });
        if (!put.ok) throw new Error(`Upload failed (${put.status})`);
        await api.post(`/v1/admin/products/${p.id}/images`, { objectKey });
      }
      refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Stack gap="xs">
      <Group justify="space-between">
        <Text fw={600}>Photos</Text>
        <FileButton onChange={(f) => void add(f)} accept="image/png,image/jpeg,image/webp" multiple>
          {(props) => (
            <Button {...props} size="xs" variant="default" leftSection={<IconPhotoUp size={16} />} loading={busy} disabled={p.images.length >= 8}>
              Add photos
            </Button>
          )}
        </FileButton>
      </Group>
      {p.images.length === 0 ? (
        <Text size="sm" c="dimmed">
          No photos yet. Clear photos on a white background sell best; the first photo is the thumbnail.
        </Text>
      ) : (
        <SimpleGrid cols={5} spacing="xs">
          {p.images.map((img) => (
            <div key={img.id} style={{ position: 'relative' }}>
              <ZoomImage src={img.url} h={88} />
              <ActionIcon
                size="sm"
                color="red"
                variant="filled"
                style={{ position: 'absolute', top: 4, right: 4 }}
                aria-label="Remove photo"
                onClick={() => remove.mutate(img.id)}
              >
                <IconTrash size={14} />
              </ActionIcon>
            </div>
          ))}
        </SimpleGrid>
      )}
      {error && (
        <Text size="xs" c="red">
          {error}
        </Text>
      )}
    </Stack>
  );
}

function VariantsSection({ p }: { p: ProductDetail }) {
  const [editing, setEditing] = useState<string | null>(null); // variant id or 'new'
  return (
    <Stack>
      {p.variants.map((v) =>
        editing === v.id ? (
          <VariantEditor key={v.id} productId={p.id} variant={v} onDone={() => setEditing(null)} />
        ) : (
          <VariantCard key={v.id} v={v} onEdit={() => setEditing(v.id)} />
        ),
      )}
      {editing === 'new' ? (
        <VariantEditor productId={p.id} onDone={() => setEditing(null)} />
      ) : (
        <Button variant="light" leftSection={<IconPlus size={16} />} w="fit-content" onClick={() => setEditing('new')} disabled={p.variants.length >= 20}>
          Add variant
        </Button>
      )}
    </Stack>
  );
}

function VariantCard({ v, onEdit }: { v: Variant; onEdit: () => void }) {
  const c = v.pendingChange;
  return (
    <Paper withBorder p="sm" radius="md" style={{ opacity: v.isActive ? 1 : 0.6 }}>
      <Group justify="space-between" align="flex-start">
        <div>
          <Group gap="xs">
            <Text fw={600}>{v.name}</Text>
            {!v.isActive && <Badge size="xs" color="gray">Inactive</Badge>}
            {v.sku && (
              <Text size="xs" c="dimmed">
                SKU {v.sku}
              </Text>
            )}
          </Group>
          <Text size="sm">
            {rupees(v.pricePaise)}{' '}
            <Text span size="xs" c="dimmed" td="line-through">
              {rupees(v.mrpPaise)}
            </Text>
            {v.minOrderQty > 1 && (
              <Text span size="xs" c="dimmed">
                {' '}
                · min {v.minOrderQty}
              </Text>
            )}
          </Text>
          {v.slabs.length > 0 && (
            <Text size="xs" c="dimmed">
              Bulk: {v.slabs.map((s) => `${s.minQty}+ at ${rupees(s.pricePaise)}`).join(', ')}
            </Text>
          )}
        </div>
        <Button size="xs" variant="subtle" leftSection={<IconEdit size={14} />} onClick={onEdit}>
          Edit
        </Button>
      </Group>
      <Text size="sm" mt="xs" c={v.stockQty === 0 ? 'red' : undefined}>
        {v.stockQty === 0 ? 'Out of stock' : `${count(v.stockQty)} pieces in stock`}
      </Text>
      {c && (
        <Alert color="teal" p="xs" mt="xs">
          <Text size="sm">
            The shop asked for {changeText(c)}. <Link to="/catalog/stock-changes">Decide</Link>
          </Text>
        </Alert>
      )}
    </Paper>
  );
}

function VariantEditor({ productId, variant, onDone }: { productId: string; variant?: Variant; onDone: () => void }) {
  const [v, setV] = useState<VariantForm>(
    variant
      ? {
          name: variant.name,
          sku: variant.sku ?? '',
          mrpPaise: variant.mrpPaise,
          pricePaise: variant.pricePaise,
          stockQty: variant.stockQty,
          minOrderQty: variant.minOrderQty,
          isActive: variant.isActive,
          slabs: variant.slabs,
        }
      : emptyVariant(),
  );
  const [tried, setTried] = useState(false);
  const problems = variantProblems(v);
  const save = useAction({
    run: () =>
      variant
        ? api.patch<ProductDetail>(`/v1/admin/products/variants/${variant.id}`, {
            ...variantBody(v),
            // Sent only when edited: pieces may have sold since this form was opened.
            stockQty: v.stockQty === variant.stockQty ? undefined : v.stockQty,
            sku: v.sku.trim() || null,
            isActive: v.isActive,
          })
        : api.post<ProductDetail>(`/v1/admin/products/${productId}/variants`, variantBody(v)),
    success: variant ? 'Variant saved' : 'Variant added',
    invalidate: [['product', productId], ['products']],
    onDone,
  });
  return (
    <Paper withBorder p="sm" radius="md" bg="var(--mantine-color-default-hover)">
      <VariantFields value={v} onChange={setV} withActive={!!variant} />
      {tried && problems.length > 0 && (
        <Alert color="red" mt="sm" p="xs">
          {problems.map((m) => (
            <Text key={m} size="sm">
              • {m}
            </Text>
          ))}
        </Alert>
      )}
      <Group justify="flex-end" mt="sm">
        <Button variant="default" size="xs" onClick={onDone}>
          Cancel
        </Button>
        <Button
          size="xs"
          loading={save.isPending}
          onClick={() => {
            setTried(true);
            if (problems.length === 0) save.mutate(undefined);
          }}
        >
          Save variant
        </Button>
      </Group>
    </Paper>
  );
}

// ------------------------------------------------------------------------------------- fields

function DetailsFields({ value: d, onChange, withShop }: { value: DetailsForm; onChange: (d: DetailsForm) => void; withShop?: boolean }) {
  const shops = useQuery({
    queryKey: ['wholesalers', 'approved-only'],
    queryFn: () => api.get<Page<UserListItem>>('/v1/admin/users', { role: 'wholesaler', status: 'approved', limit: 100 }),
    enabled: !!withShop,
  });
  const categories = useQuery({ queryKey: ['admin-categories'], queryFn: () => api.get<{ items: Category[] }>('/v1/admin/categories') });
  const brands = useQuery({ queryKey: ['admin-brands'], queryFn: () => api.get<{ items: Brand[] }>('/v1/admin/brands') });
  const cats = categories.data?.items ?? [];
  const label = (c: Category) => {
    const parent = cats.find((x) => x.id === c.parentId);
    return parent ? `${parent.name} › ${c.name}` : c.name;
  };
  return (
    <Stack gap="sm">
      {withShop && (
        <Select
          label="Shop"
          description="The wholesaler who sells it. This cannot be changed later."
          required
          searchable
          value={d.wholesalerId}
          onChange={(v) => onChange({ ...d, wholesalerId: v })}
          data={(shops.data?.items ?? []).map((w) => ({ value: w.id, label: w.businessName ?? w.name }))}
        />
      )}
      <TextInput
        label="Product name"
        placeholder="Display combo for Aero A15"
        description="Say what it is and which phones it fits, e.g. “Display combo for Aero A15”."
        required
        value={d.name}
        maxLength={150}
        onChange={(e) => onChange({ ...d, name: e.currentTarget.value })}
      />
      <SimpleGrid cols={2}>
        <Select
          label="Category"
          required
          searchable
          value={d.categoryId}
          onChange={(v) => onChange({ ...d, categoryId: v })}
          data={cats.filter((c) => c.isActive || c.id === d.categoryId).map((c) => ({ value: c.id, label: label(c) }))}
        />
        <Select
          label="Brand"
          clearable
          searchable
          value={d.brandId}
          onChange={(v) => onChange({ ...d, brandId: v })}
          data={(brands.data?.items ?? []).filter((b) => b.isActive || b.id === d.brandId).map((b) => ({ value: b.id, label: b.name }))}
        />
        <TextInput label="Part number (optional)" placeholder="A15-LCD-01" value={d.partNumber} maxLength={60} onChange={(e) => onChange({ ...d, partNumber: e.currentTarget.value })} />
      </SimpleGrid>
      <Textarea
        label="Description"
        placeholder="Fits Aero A15 and A15s. Original quality. 6 months warranty."
        description="Compatible models, quality grade, warranty. Retailers see this on the product page."
        autosize
        minRows={2}
        maxRows={8}
        maxLength={5000}
        value={d.description}
        onChange={(e) => onChange({ ...d, description: e.currentTarget.value })}
      />
    </Stack>
  );
}

function VariantFields({ value: v, onChange, withActive }: { value: VariantForm; onChange: (v: VariantForm) => void; withActive?: boolean }) {
  return (
    <Stack gap="xs">
      <SimpleGrid cols={2}>
        <TextInput label="Variant" placeholder="Black, With frame, Pack of 10…" value={v.name} maxLength={80} onChange={(e) => onChange({ ...v, name: e.currentTarget.value })} />
        <TextInput label="SKU (optional)" placeholder="A15-BLK" value={v.sku} maxLength={60} onChange={(e) => onChange({ ...v, sku: e.currentTarget.value })} />
      </SimpleGrid>
      <SimpleGrid cols={4}>
        <MoneyInput label="List price" description="Shown crossed out" paise={v.mrpPaise} onPaise={(mrpPaise) => onChange({ ...v, mrpPaise })} />
        <MoneyInput
          label="Price"
          description="What the retailer sees"
          paise={v.pricePaise}
          onPaise={(pricePaise) => onChange({ ...v, pricePaise })}
          error={v.mrpPaise && v.pricePaise && v.pricePaise > v.mrpPaise ? 'Above list price' : undefined}
        />
        <NumberInput label="Stock" description="Pieces" min={0} max={1_000_000} allowDecimal={false} value={v.stockQty} onChange={(n) => onChange({ ...v, stockQty: Math.max(0, Number(n) || 0) })} />
        <NumberInput label="Minimum order" description="Pieces" min={1} allowDecimal={false} value={v.minOrderQty} onChange={(n) => onChange({ ...v, minOrderQty: Math.max(1, Number(n) || 1) })} />
      </SimpleGrid>
      <Text size="xs" fw={600} c="dimmed">
        Bulk offers (optional)
      </Text>
      {v.slabs.map((s, i) => (
        <Group key={i} gap="xs" align="flex-end">
          <NumberInput
            size="xs"
            label={i === 0 ? 'From quantity' : undefined}
            min={2}
            allowDecimal={false}
            value={s.minQty ?? ''}
            onChange={(n) => onChange({ ...v, slabs: v.slabs.map((x, j) => (j === i ? { ...x, minQty: n === '' ? null : Number(n) } : x)) })}
            w={120}
          />
          <MoneyInput
            size="xs"
            label={i === 0 ? 'Price each' : undefined}
            paise={s.pricePaise}
            onPaise={(pricePaise) => onChange({ ...v, slabs: v.slabs.map((x, j) => (j === i ? { ...x, pricePaise } : x)) })}
            w={140}
          />
          <CloseButton aria-label="Remove bulk offer" onClick={() => onChange({ ...v, slabs: v.slabs.filter((_, j) => j !== i) })} />
        </Group>
      ))}
      <Group justify="space-between">
        <Button
          size="compact-xs"
          variant="subtle"
          leftSection={<IconPlus size={12} />}
          disabled={v.slabs.length >= 5}
          onClick={() => onChange({ ...v, slabs: [...v.slabs, { minQty: null, pricePaise: null }] })}
        >
          Add bulk offer
        </Button>
        {withActive && <Switch label="Available to order" checked={v.isActive} onChange={(e) => onChange({ ...v, isActive: e.currentTarget.checked })} />}
      </Group>
    </Stack>
  );
}
