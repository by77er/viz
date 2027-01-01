/**
 * Queries the recording offers where Explore has none yet (contracts/public.ts `examples`): what somebody would ask of a shop in
 * the middle of an incident, for a visitor who does not know its metrics. The first is where to begin.
 */
import type { RecordingExample } from '../../contracts/public.ts'

export const EXAMPLES: readonly RecordingExample[] = [
  { title: 'Request rate by service', query: 'sum by (service) (rate(http_requests_total[5m]))' },
  { title: 'Share of checkouts that fail', query: 'sum(rate(http_requests_total{service="frontend",route="/checkout",status=~"5.."}[5m])) / sum(rate(http_requests_total{service="frontend",route="/checkout"}[5m]))' },
  { title: 'What the card provider answers', query: 'sum by (outcome) (rate(payment_provider_requests_total[5m]))' },
  { title: 'p99 latency by service', query: 'histogram_quantile(0.99, sum by (le, service) (rate(http_request_duration_seconds_bucket[5m])))' },
  { title: 'Orders waiting to be charged', query: 'max(checkout_orders_queue_depth)' },
]
