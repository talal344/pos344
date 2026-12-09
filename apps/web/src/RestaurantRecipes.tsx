import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ClipboardList, Plus, Trash2 } from 'lucide-react'
import { ApiError, endpoint, quantity, request, type Page, type WorkspaceScope } from './api'
import { decimalQuantity, ProductPicker, quantityInMillis, TablePage } from './InventoryCommon'
import { ErrorNotice, Field, Modal, Skeleton, Status } from './ui'

type Ingredient = { productId: string; name: string; sku: string; quantity: string; unit?: string | null }
type Recipe = { productId: string; name: string; sku: string; version: number; active: boolean; ingredients: Ingredient[] }
type Selection = Pick<Recipe, 'productId' | 'name'>
type Context = { token: string; scope: WorkspaceScope }
const resource = 'restaurant/recipes'

export default function RestaurantRecipes({ token, scope }: Context) {
  const { business, warehouse } = scope
  const cache = useQueryClient()
  const [page, setPage] = useState(1)
  const [choosing, setChoosing] = useState(false)
  const [selection, setSelection] = useState<Selection>()
  const key = ['restaurant-recipes', business.id]
  const recipes = useQuery({
    queryKey: [...key, 'list', page],
    queryFn: ({ signal }) => request<Page<Recipe>>(token, endpoint(business.id, resource, { page }), { signal }),
  })
  const writable = business.permissions.includes('products.write')

  return <section className="page">
    <div className="page-heading">
      <div><p className="breadcrumb"><ClipboardList size={14} /> Sales</p><h1>Recipes</h1>
        <p className="page-subtitle">Ingredients per menu item</p></div>
      {writable && <button type="button" className="button button-primary" onClick={() => setChoosing(true)}>
        <Plus size={16} /> Choose menu item
      </button>}
    </div>
    <article className="card">
      <TablePage data={recipes.data} loading={recipes.isPending} error={recipes.error} retry={() => void recipes.refetch()}
        page={page} setPage={setPage} headers={['Menu item', 'Ingredients per item', 'Version', 'Status', 'Actions']}
        render={recipes.data?.items.map((recipe) => <tr key={recipe.productId}>
          <th scope="row">{recipe.name}<small className="receipt-sku">{recipe.sku}</small></th>
          <td>{recipe.ingredients.map((line) => `${line.name} · ${quantity(line.quantity)}${line.unit ? ` ${line.unit}` : ''}`).join(', ') || '—'}</td>
          <td>{recipe.version}</td><td><Status value={recipe.active ? 'active' : 'inactive'} /></td>
          <td>{writable && <button type="button" className="text-button" onClick={() => setSelection(recipe)}>Edit recipe</button>}</td>
        </tr>)} />
    </article>
    {choosing && <Modal title="Choose menu item" description="Select a product to open its recipe." onClose={() => setChoosing(false)}>
      <div className="panel-notice"><ProductPicker token={token} businessId={business.id} warehouseId={warehouse.id}
        selected={[]} add={(product) => { setChoosing(false); setSelection({ productId: product.id, name: product.name }) }} /></div>
    </Modal>}
    {selection && <RecipeDialog token={token} scope={scope} selection={selection} close={() => setSelection(undefined)}
      saved={async () => {
        setSelection(undefined)
        await Promise.all(['restaurant-recipes', 'production-recipes', 'sale-products', 'restaurant-order'].map((name) =>
          cache.invalidateQueries({ queryKey: [name, business.id] })))
      }} />}
  </section>
}

function RecipeDialog({ token, scope, selection, close, saved }: Context & { selection: Selection; close: () => void; saved: () => Promise<void> }) {
  const query = useQuery({
    queryKey: ['restaurant-recipes', scope.business.id, selection.productId],
    queryFn: ({ signal }) => request<Recipe | null>(token, endpoint(scope.business.id, `${resource}/${selection.productId}`), { signal }),
  })
  if (query.isSuccess) return <RecipeEditor token={token} scope={scope} selection={selection} recipe={query.data}
    close={close} saved={saved} refresh={() => void query.refetch()} key={query.data?.version ?? 0} />
  return <Modal title={selection.name} description="Recipe ingredients" onClose={close}>
    <div className="panel-notice">{query.isPending ? <Skeleton className="table-skeleton" /> :
      <ErrorNotice error={query.error} retry={() => void query.refetch()} />}</div>
  </Modal>
}

function RecipeEditor({ token, scope, selection, recipe, close, saved, refresh }: Context & {
  selection: Selection; recipe: Recipe | null; close: () => void; saved: () => Promise<void>; refresh: () => void
}) {
  const [ingredients, setIngredients] = useState(recipe?.ingredients ?? [])
  const [confirm, setConfirm] = useState(false)
  const mutation = useMutation({
    mutationFn: (lines: Ingredient[]) => request(token, endpoint(scope.business.id, `${resource}/${selection.productId}`), {
      method: 'PUT', body: JSON.stringify({ version: recipe?.version ?? 0,
        ingredients: lines.map(({ productId, quantity }) => ({ productId, quantity })) }),
    }),
    onSuccess: saved,
  })
  const stale = mutation.error instanceof ApiError && mutation.error.code === 'RECIPE_CHANGED'
  const valid = ingredients.length > 0 && ingredients.every((line) => quantityInMillis(line.quantity) > 0n)

  return <Modal title={selection.name} description="Enter ingredient quantities in their inventory units for one menu item."
    onClose={close} closeDisabled={mutation.isPending}>
    {confirm ? <div className="panel-notice">Turn off automatic ingredient consumption for future sales of this item?</div> :
      <fieldset className="panel-notice phase3-form" disabled={mutation.isPending || stale}>
        <ul className="cart-lines">{ingredients.map((line) => <li key={line.productId}>
          <div><strong>{line.name}</strong><small>{line.sku}</small></div>
          <Field label={`Quantity of ${line.name}${line.unit ? ` (${line.unit})` : ''}`}>
            <input inputMode="decimal" pattern={decimalQuantity} maxLength={13} value={line.quantity}
              onChange={(event) => setIngredients((current) => current.map((row) =>
                row.productId === line.productId ? { ...row, quantity: event.target.value } : row))} />
          </Field>
          <button className="icon-button" type="button" aria-label={`Remove ${line.name}`}
            onClick={() => setIngredients((current) => current.filter(({ productId }) => productId !== line.productId))}><Trash2 size={16} /></button>
        </li>)}</ul>
        {ingredients.length < 50 && <ProductPicker token={token} businessId={scope.business.id} warehouseId={scope.warehouse.id}
          selected={[selection.productId, ...ingredients.map(({ productId }) => productId)]}
          add={(product) => setIngredients((current) => [...current, { productId: product.id, name: product.name, sku: product.sku, quantity: '1' }])} />}
      </fieldset>}
    {mutation.isError && <div className="panel-notice"><ErrorNotice error={mutation.error} /></div>}
    <div className="modal-actions">
      <button type="button" className="button" onClick={confirm ? () => setConfirm(false) : close} disabled={mutation.isPending}>Cancel</button>
      {stale ? <button type="button" className="button button-primary" onClick={() => { refresh(); mutation.reset(); setConfirm(false) }}>Reload recipe</button> : <>
        {recipe?.active && !confirm && <button type="button" className="button" disabled={mutation.isPending} onClick={() => setConfirm(true)}>Disable recipe</button>}
        <button type="button" className="button button-primary" disabled={mutation.isPending || (!confirm && !valid)}
          onClick={() => mutation.mutate(confirm ? [] : ingredients)}>{confirm ? 'Confirm disable' : 'Save recipe'}</button>
      </>}
    </div>
  </Modal>
}
