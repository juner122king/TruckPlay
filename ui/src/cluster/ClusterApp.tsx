import { useEffect } from 'react'
import { ClusterRenderer } from './ClusterRenderer'
import { connectClusterStore, useClusterStore } from './state/clusterStore'

export function ClusterApp() {
  useEffect(() => connectClusterStore(), [])
  const state = useClusterStore()
  return <ClusterRenderer state={state} />
}
