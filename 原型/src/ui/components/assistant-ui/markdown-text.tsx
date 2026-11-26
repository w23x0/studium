// 来自 assistant-ui 模板 0.0.121（MIT）；加了公式（remark-math + KaTeX）与流式公式预处理、中日韩标点旁的加粗（remark-cjk-friendly）；
// 书里出处标记换成链接、再由链接组件画成出处小标签。

import '@assistant-ui/react-markdown/styles/dot.css';

import {
  type CodeHeaderProps,
  MarkdownTextPrimitive,
  unstable_memoizeMarkdownComponents as memoizeMarkdownComponents,
  useIsMarkdownCodeBlock,
} from '@assistant-ui/react-markdown';
import remarkCjkFriendly from 'remark-cjk-friendly';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';
import { useAuiState } from '@assistant-ui/react';
import Markdown, { type Components } from 'react-markdown';
import { type FC, memo, useCallback, useMemo } from 'react';
import { prepareMath } from '@/lib/math';
import { CitationChip } from '@/components/sources/citation';
import { citationIndex, linkCitations } from '@/source-model';
import { CheckIcon, CopyIcon } from 'lucide-react';

import { TooltipIconButton } from '@/components/assistant-ui/tooltip-icon-button';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import { cn } from '@/lib/utils';

/** 加粗等记号紧挨中日韩标点时也生效（如“**问题？**接着”；CommonMark 原规则在这里不认）。 */
const REMARK = [remarkGfm, remarkCjkFriendly, remarkMath];

const MarkdownTextImpl = () => {
  const streaming = useAuiState((s) => s.message.status?.type === 'running');
  const preprocess = useCallback(
    (t: string) => prepareMath(linkCitations(t, streaming), streaming),
    [streaming],
  );
  return (
    <MarkdownTextPrimitive
      remarkPlugins={REMARK}
      rehypePlugins={[rehypeKatex]}
      preprocess={preprocess}
      className="aui-md"
      components={defaultComponents}
      defer
    />
  );
};

export const MarkdownText = memo(MarkdownTextImpl);

const CodeHeader: FC<CodeHeaderProps> = ({ language, code }) => {
  const { isCopied, copyToClipboard } = useCopyToClipboard();
  const onCopy = () => {
    if (!code || isCopied) return;
    copyToClipboard(code);
  };

  return (
    <div className="aui-code-header-root bg-code mt-3 flex items-center justify-between rounded-t-[0.6rem] border border-b-0 px-3.5 py-1.5 text-xs">
      <span className="aui-code-header-language text-muted-foreground font-medium lowercase">
        {language}
      </span>
      <TooltipIconButton tooltip="复制" onClick={onCopy}>
        {!isCopied && <CopyIcon className="animate-in zoom-in-75 fade-in duration-150" />}
        {isCopied && <CheckIcon className="animate-in zoom-in-50 fade-in duration-200 ease-out" />}
      </TooltipIconButton>
    </div>
  );
};

/** 两种渲染共用的标签样式（assistant-ui 的消息里、学习页的文字块里）。 */
const mdComponents = {
  h1: ({ className, ...props }) => (
    <h1
      className={cn(
        'aui-md-h1 mt-5 mb-2 scroll-m-20 text-xl font-semibold first:mt-0 last:mb-0',
        className,
      )}
      {...props}
    />
  ),
  h2: ({ className, ...props }) => (
    <h2
      className={cn(
        'aui-md-h2 mt-5 mb-2 scroll-m-20 text-lg font-semibold first:mt-0 last:mb-0',
        className,
      )}
      {...props}
    />
  ),
  h3: ({ className, ...props }) => (
    <h3
      className={cn(
        'aui-md-h3 mt-4 mb-1.5 scroll-m-20 text-base font-semibold first:mt-0 last:mb-0',
        className,
      )}
      {...props}
    />
  ),
  h4: ({ className, ...props }) => (
    <h4
      className={cn(
        'aui-md-h4 mt-3.5 mb-1 scroll-m-20 text-base font-medium first:mt-0 last:mb-0',
        className,
      )}
      {...props}
    />
  ),
  h5: ({ className, ...props }) => (
    <h5
      className={cn('aui-md-h5 mt-3 mb-1 text-sm font-semibold first:mt-0 last:mb-0', className)}
      {...props}
    />
  ),
  h6: ({ className, ...props }) => (
    <h6
      className={cn('aui-md-h6 mt-3 mb-1 text-sm font-medium first:mt-0 last:mb-0', className)}
      {...props}
    />
  ),
  p: ({ className, ...props }) => (
    <p
      className={cn(
        'aui-md-p my-[0.65rem] leading-relaxed first:mt-0 last:mb-0 max-md:leading-[1.4375]',
        className,
      )}
      {...props}
    />
  ),
  a: ({ className, href, ...props }) => {
    const cite = citationIndex(href);
    if (cite !== undefined) return <CitationChip index={cite} />;
    return (
      <a
        className={cn(
          'aui-md-a text-info-foreground underline-offset-2 hover:underline',
          className,
        )}
        href={href}
        {...props}
      />
    );
  },
  blockquote: ({ className, ...props }) => (
    <blockquote
      className={cn('aui-md-blockquote my-[0.65rem] border-s-2 border-current/35 ps-3', className)}
      {...props}
    />
  ),
  ul: ({ className, ...props }) => (
    <ul
      className={cn(
        'aui-md-ul marker:text-muted-foreground my-[0.65rem] ms-5 list-disc [&>li]:mt-1',
        className,
      )}
      {...props}
    />
  ),
  ol: ({ className, ...props }) => (
    <ol
      className={cn(
        'aui-md-ol marker:text-muted-foreground my-[0.65rem] ms-6 list-decimal [&>li]:mt-1',
        className,
      )}
      {...props}
    />
  ),
  hr: ({ className, ...props }) => (
    <hr className={cn('aui-md-hr border-border my-5', className)} {...props} />
  ),
  table: ({ className, ...props }) => (
    <div className="aui-md-table-wrapper my-3 overflow-x-auto">
      <table
        className={cn('aui-md-table w-full border-separate border-spacing-0', className)}
        {...props}
      />
    </div>
  ),
  th: ({ className, ...props }) => (
    <th
      className={cn(
        'aui-md-th bg-muted px-3 py-1.5 text-start font-medium first:rounded-ss-lg last:rounded-se-lg [[align=center]]:text-center [[align=right]]:text-right',
        className,
      )}
      {...props}
    />
  ),
  td: ({ className, ...props }) => (
    <td
      className={cn(
        'aui-md-td border-muted-foreground/20 border-s border-b px-3 py-1.5 text-start last:border-e [[align=center]]:text-center [[align=right]]:text-right',
        className,
      )}
      {...props}
    />
  ),
  tr: ({ className, ...props }) => (
    <tr
      className={cn(
        'aui-md-tr m-0 border-b p-0 first:border-t [&:last-child>td:first-child]:rounded-es-lg [&:last-child>td:last-child]:rounded-ee-lg',
        className,
      )}
      {...props}
    />
  ),
  li: ({ className, ...props }) => (
    <li className={cn('aui-md-li leading-relaxed max-md:leading-[1.4375]', className)} {...props} />
  ),
  strong: ({ className, ...props }) => (
    <strong className={cn('aui-md-strong font-semibold', className)} {...props} />
  ),
  sup: ({ className, ...props }) => (
    <sup className={cn('aui-md-sup [&>a]:text-xs [&>a]:no-underline', className)} {...props} />
  ),
  pre: ({ className, ...props }) => (
    <pre
      className={cn(
        'aui-md-pre bg-code overflow-x-auto rounded-t-none rounded-b-[0.6rem] border border-t-0 p-3.5 font-mono text-[0.8rem] leading-relaxed',
        className,
      )}
      {...props}
    />
  ),
  code: function Code({ className, ...props }) {
    const isCodeBlock = useIsMarkdownCodeBlock();
    return (
      <code
        className={cn(
          !isCodeBlock &&
            'aui-md-inline-code bg-code rounded-[0.3rem] border px-1 py-px font-mono text-[0.85em]',
          className,
        )}
        {...props}
      />
    );
  },
} satisfies Parameters<typeof memoizeMarkdownComponents>[0];

const defaultComponents = memoizeMarkdownComponents({ ...mdComponents, CodeHeader });

/**
 * 不靠 assistant-ui 消息上下文的同款渲染（W10 学习页的文字块）：公式、表格、出处标记照旧；
 * streaming 时没写完的公式先显示原文（实现选型「公式流式显示」）。代码块不带复制栏。
 */
export const PlainMarkdown = memo(function PlainMarkdown(props: {
  text: string;
  streaming?: boolean;
}) {
  const streaming = props.streaming === true;
  const text = useMemo(
    () => prepareMath(linkCitations(props.text, streaming), streaming),
    [props.text, streaming],
  );
  return (
    <div className="aui-md">
      <Markdown remarkPlugins={REMARK} rehypePlugins={[rehypeKatex]} components={plainComponents}>
        {text}
      </Markdown>
    </div>
  );
});

const plainComponents: Components = {
  // 两边的类型写法不同（assistant-ui 的与 react-markdown 的），标签样式是同一套
  ...(mdComponents as Components),
  pre: ({ className, ...props }) => (
    <pre
      className={cn(
        'aui-md-pre bg-code my-[0.65rem] overflow-x-auto rounded-[0.6rem] border p-3.5 font-mono text-[0.8rem] leading-relaxed',
        className,
      )}
      {...props}
    />
  ),
  code: ({ className, ...props }) => (
    <code
      className={cn(
        className === undefined &&
          'aui-md-inline-code bg-code rounded-[0.3rem] border px-1 py-px font-mono text-[0.85em]',
        className,
      )}
      {...props}
    />
  ),
};
