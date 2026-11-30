import { ClusterRenderer } from './ClusterRenderer'
import { useClusterStore } from './state/clusterStore'

export function ClusterApp() {
  const state = useClusterStore()
  return <ClusterRenderer state={state} />
}
