import parse, {
  type DOMNode,
  Element,
  type HTMLReactParserOptions,
  domToReact
} from 'html-react-parser'
import React, { type ReactNode } from 'react'

import {
  isEllipsisClass,
  isInvisibleClass
} from '@/lib/utils/text/statusBodyClasses'

/**
 * A post's already-sanitized HTML (`sanitizedHtml`, the same markup the post
 * page renders) for the embed card. The card sits in a third-party page's
 * frame, so every link opens in a new tab, absolute on `origin` (a hashtag or
 * mention the renderer wrote as a path would otherwise resolve inside the
 * frame) and only when it is http(s). No event handlers: this renders on the
 * server, and there is no app around it to route a click.
 */
export const renderEmbedContent = (html: string, origin: string): ReactNode => {
  const options: HTMLReactParserOptions = {
    replace: (node: DOMNode) => {
      if (!(node instanceof Element)) return undefined
      if (node.name === 'span') {
        if (isInvisibleClass(node.attribs.class)) {
          return (
            <span className="hidden">
              {domToReact(node.children as DOMNode[], options)}
            </span>
          )
        }
        if (isEllipsisClass(node.attribs.class)) {
          return (
            <span className='after:content-["…"]'>
              {domToReact(node.children as DOMNode[], options)}
            </span>
          )
        }
        return undefined
      }
      if (node.name !== 'a') return undefined

      const children = domToReact(node.children as DOMNode[], options)
      let href: string | null = null
      try {
        const url = new URL(node.attribs.href ?? '', origin)
        if (url.protocol === 'https:' || url.protocol === 'http:') {
          href = url.href
        }
      } catch {
        href = null
      }
      if (!href) return <span>{children}</span>
      return (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer nofollow"
          className={node.attribs.class}
        >
          {children}
        </a>
      )
    }
  }
  return parse(html, options)
}
