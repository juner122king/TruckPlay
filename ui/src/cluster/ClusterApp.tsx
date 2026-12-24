import { useEffect } from 'react'
import { LiveClusterRenderer } from './ClusterRenderer'
import { connectClusterStore } from './state/clusterStore'

export function ClusterApp() {
  useEffect(() => connectClusterStore(), [])
  return <LiveClusterRenderer />
}
