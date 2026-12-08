import { RELEASED_ACCOUNT_SERVICES, type Service, type SignedIn } from '../accounts'
import type { Note, Words } from '../onboarding/words'
import { Button, Group, Panel, Row } from '../room/parts'
import { useSignOut, useWords } from '../room/room'
import {
  type HostStatus,
  appleMusicSignIn,
  appleMusicSignOut,
  bilibiliSignIn,
  bilibiliSignOut,
  douyinSignIn,
  douyinSignOut,
  hongguoSignIn,
  hongguoSignOut,
  ximalayaSignIn,
  ximalayaSignOut,
  neteaseSignIn,
  neteaseSignOut,
  qqmusicSignIn,
  qqmusicSignOut,
  youtubeSignIn,
  youtubeSignOut,
} from '../useHostStatus'
import type { PageProps } from './page'

/** Each service: its name, its app on the screen, its sign-in and sign-out, and what its status says. */
const SERVICES: Record<
  Service,
  {
    name: string
    signIn(): Promise<void>
    signOut(): Promise<void>
    signingIn(status: HostStatus | null): boolean
    /** Its words while signing in (YouTube's are the accounts' own). */
    words(words: Words): { finishInWindow: string; signingIn: Note }
  }
> = {
  youtube: {
    name: 'YouTube',
    signIn: youtubeSignIn,
    signOut: youtubeSignOut,
    signingIn: (status) => status?.youtubeSigningIn ?? false,
    words: (words) => words.accounts,
  },
  bilibili: {
    name: '哔哩哔哩',
    signIn: bilibiliSignIn,
    signOut: bilibiliSignOut,
    signingIn: (status) => status?.bilibiliSigningIn ?? false,
    words: (words) => words.accounts,
  },
  ximalaya: {
    name: '喜马拉雅',
    signIn: ximalayaSignIn,
    signOut: ximalayaSignOut,
    signingIn: (status) => status?.ximalayaSigningIn ?? false,
    words: (words) => words.accounts,
  },
  douyin: {
    name: '抖音',
    signIn: douyinSignIn,
    signOut: douyinSignOut,
    signingIn: (status) => status?.douyinSigningIn ?? false,
    words: (words) => words.accounts,
  },
  hongguo: {
    name: '红果短剧',
    signIn: hongguoSignIn,
    signOut: hongguoSignOut,
    signingIn: (status) => status?.hongguoSigningIn ?? false,
    words: (words) => words.accounts,
  },
  netease: {
    name: '网易云音乐',
    signIn: neteaseSignIn,
    signOut: neteaseSignOut,
    signingIn: (status) => status?.neteaseSigningIn ?? false,
    words: (words) => words.accounts,
  },
  qqmusic: {
    name: 'QQ音乐',
    signIn: qqmusicSignIn,
    signOut: qqmusicSignOut,
    signingIn: (status) => status?.qqmusicSigningIn ?? false,
    words: (words) => words.accounts,
  },
  appleMusic: {
    name: 'Apple Music',
    signIn: appleMusicSignIn,
    signOut: appleMusicSignOut,
    signingIn: (status) => status?.appleMusicSigningIn ?? false,
    words: (words) => words.appleMusic,
  },
}

/**
 * Media Accounts (wide two-column): sign in to each released music, radio, or video service in its own window.
 */
export function Accounts({ status, cw, signedIn }: PageProps) {
  return (
    <Panel place="page" title={cw.accounts.title} sub={cw.accounts.sub}>
      <Group place={4}>
        {RELEASED_ACCOUNT_SERVICES.map((each) => (
          <Account key={each} service={each} status={status} signedIn={signedIn} />
        ))}
      </Group>
    </Panel>
  )
}

/** A service: signed in or not (as last known), and its button. */
function Account({
  service,
  status,
  signedIn: all,
}: {
  service: Service
  status: HostStatus | null
  signedIn: SignedIn
}) {
  const words = useWords()
  const w = words.accounts
  const s = SERVICES[service]
  const known = all[service]
  const signedIn = known ?? false
  const signingIn = s.signingIn(status)
  const signOut = useSignOut(signedIn, s.signOut)
  return (
    <Row
      title={s.name}
      detail={signingIn ? s.words(words).finishInWindow : signedIn ? w.signedIn : w.notSignedIn}
      accessory={
        signedIn ? (
          <Button glass small busy={signOut.signingOut} onClick={signOut.start}>
            {w.signOut}
          </Button>
        ) : (
          <Button glass small busy={signingIn} onClick={() => s.signIn()}>
            {w.signIn}
          </Button>
        )
      }
    />
  )
}
