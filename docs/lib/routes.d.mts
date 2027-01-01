export interface Param {
  name: string
  in: 'query' | 'path'
  description: string
  schema: object
  needs?: boolean
  gives?: string
  everywhere?: boolean
}
export interface Route {
  id: string
  tag: string
  path: string
  methods: string[]
  scope: string | null
  what: string
  more?: string
  not?: string
  params: Param[]
  answers: Record<string, object>
}
export const ROUTES: Route[]
export const SCHEMAS: Record<string, object>
