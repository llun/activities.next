import { FC, ReactNode } from 'react'

import { Modal } from '@/app/Modal'
import { MAIN_CONTENT_ID } from '@/lib/components/layout/mainContent'

interface LayoutProps {
  children: ReactNode
}

const Layout: FC<LayoutProps> = ({ children }) => {
  return (
    <main
      id={MAIN_CONTENT_ID}
      className="relative flex min-h-dvh items-center justify-center px-4 py-12 outline-none"
    >
      <div className="w-full max-w-md">{children}</div>
      <Modal />
    </main>
  )
}

export default Layout
