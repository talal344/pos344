import { useQuery } from '@tanstack/react-query'
import { request, type Business } from './api'

export type IndustryRegistry = {
  presets: { code: string; label: string; moduleCode: string | null }[]
  modules: { code: string; label: string }[]
}

export function useIndustryRegistry(token: string) {
  return useQuery({
    queryKey: ['industry-presets'],
    queryFn: ({ signal }) => request<IndustryRegistry>(token, '/industry-presets', { signal }),
    staleTime: Infinity,
  })
}

export function enabledIndustryModules(business: Pick<Business, 'category' | 'modules'>) {
  const legacy = business.category.trim().toLowerCase()
  return business.modules ?? [legacy === 'apparel' ? 'clothing' : legacy]
}
