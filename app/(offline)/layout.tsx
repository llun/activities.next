import { FC, ReactNode } from 'react'

import { Modal } from '@/app/Modal'

interface LayoutProps {
  children: ReactNode
}

// The `/app` launch shell draws its own full-screen chrome (sidebar, phone bar
// and its one `<main id="main-content">`), so this group adds no wrapper: the
// `(nosidebar)` layout's centred `<main>` would nest a second main around it.
const Layout: FC<LayoutProps> = ({ children }) => (
  <>
    {children}
    <Modal />
  </>
)

export default Layout
