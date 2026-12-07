// 原生一维单栏 Markdown + KaTeX + 内联 Mermaid 图表 + 轮次冻结定量图快照渲染（深入 2）。
import '@assistant-ui/react-markdown/styles/dot.css';

import {
  type CodeHeaderProps,
  MarkdownTextPrimitive,
  type MarkdownTextPrimitiveProps,
  unstable_memoizeMarkdownComponents as memoizeMarkdownComponents,
  type SyntaxHighlighterProps,
  useIsMarkdownCodeBlock,
} from '@assistant-ui/react-markdown';
import remarkCjkFriendly from 'remark-cjk-friendly';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';
import { useAuiState } from '@assistant-ui/react';
import Markdown, { type Components } from 'react-markdown';
import { type FC, memo, useCallback, useEffect, useId, useMemo, useState } from 'react';
import { prepareMath } from '@/lib/math';
import { CitationChip } from '@/components/sources/citation';
import { citationIndex, linkCitations } from '@/source-model';
import { CheckIcon, CodeIcon, CopyIcon, EyeIcon, Maximize2Icon } from 'lucide-react';
import { authenticatedUrl } from '@/api';
import { Modal } from '@/components/input/modal';
import { TooltipIconButton } from '@/components/assistant-ui/tooltip-icon-button';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import { cn } from '@/lib/utils';

const REMARK = [remarkGfm, remarkCjkFriendly, remarkMath];

let mermaidLoadPromise: Promise<typeof import('mermaid').default> | undefined;
function loadMermaid() {
  mermaidLoadPromise ??= import('mermaid').then((m) => m.default);
  return mermaidLoadPromise;
}

/** 流式安全的内联 Mermaid 结构/拓扑图渲染器（支持亮暗主题自适应与源码切换）。 */
const MermaidDiagram: FC<{ code: string }> = memo(function MermaidDiagram({ code }) {
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [svg, setSvg] = useState<string | undefined>(undefined);
  const [renderErr, setRenderErr] = useState<string | undefined>(undefined);
  const [showSource, setShowSource] = useState(false);
  const { isCopied, copyToClipboard } = useCopyToClipboard();
  const trimmed = code.trim();

  useEffect(() => {
    if (trimmed === '') return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const mermaid = await loadMermaid();
          const isDark =
            typeof document !== 'undefined' && document.documentElement.classList.contains('dark');
          mermaid.initialize({
            startOnLoad: false,
            securityLevel: 'strict',
            suppressErrorRendering: true,
            theme: isDark ? 'dark' : 'neutral',
            fontFamily: 'inherit',
          });
          await mermaid.parse(trimmed, { suppressErrors: false });
          const renderId = `mmd-${rawId}-${String(Date.now())}`;
          const res = await mermaid.render(renderId, trimmed);
          if (!cancelled) {
            setSvg(res.svg);
            setRenderErr(undefined);
          }
        } catch (err) {
          if (!cancelled) {
            setRenderErr(err instanceof Error ? err.message : String(err));
          }
        }
      })();
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [trimmed, rawId]);

  return (
    <div
      data-testid="mermaid-block"
      className="bg-card/50 my-3 overflow-hidden rounded-[0.6rem] border"
    >
      <div className="bg-code flex items-center justify-between border-b px-3 py-1 text-xs">
        <span className="text-muted-foreground font-medium">结构图 · Mermaid</span>
        <div className="flex items-center gap-1">
          <TooltipIconButton
            tooltip={showSource ? '查看图表' : '查看源码'}
            onClick={() => setShowSource((v) => !v)}
          >
            {showSource ? <EyeIcon /> : <CodeIcon />}
          </TooltipIconButton>
          <TooltipIconButton
            tooltip="复制源码"
            onClick={() => {
              if (!isCopied && trimmed !== '') copyToClipboard(trimmed);
            }}
          >
            {isCopied ? <CheckIcon /> : <CopyIcon />}
          </TooltipIconButton>
        </div>
      </div>
      {showSource || svg === undefined ? (
        <pre className="bg-code overflow-x-auto p-3.5 font-mono text-[0.8rem] leading-relaxed">
          <code>{trimmed}</code>
          {renderErr !== undefined && showSource && (
            <span className="text-muted-foreground mt-2 block text-xs">
              （图表语法待完成或无法解析：{renderErr.split('\n')[0]}）
            </span>
          )}
        </pre>
      ) : (
        <div
          className="flex justify-center overflow-x-auto p-4 [&_svg]:max-w-full [&_svg]:h-auto"
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      )}
    </div>
  );
});

const MermaidSyntaxHighlighter: FC<SyntaxHighlighterProps> = ({ code }) => (
  <MermaidDiagram code={code} />
);

const EmptyCodeHeader: FC<CodeHeaderProps> = () => null;

const LANGUAGE_OVERRIDES: NonNullable<MarkdownTextPrimitiveProps['componentsByLanguage']> = {
  mermaid: {
    CodeHeader: EmptyCodeHeader,
    SyntaxHighlighter: MermaidSyntaxHighlighter,
  },
};

/** 沙盒定量图快照与内联图片渲染（带点击放大灯箱与图注）。 */
const MarkdownImage: FC<React.ComponentPropsWithoutRef<'img'>> = ({ src, alt, className }) => {
  const [zoomed, setZoomed] = useState(false);
  if (typeof src !== 'string' || src === '') return null;
  const resolvedSrc = src.startsWith('/snapshots/')
    ? authenticatedUrl(src)
    : src.startsWith('/api/snapshots/')
      ? authenticatedUrl(src.slice('/api'.length))
      : src;
  return (
    <>
      <span className="my-3 inline-flex max-w-full flex-col items-start gap-1.5">
        <button
          type="button"
          onClick={() => setZoomed(true)}
          className="group/img bg-card relative overflow-hidden rounded-xl border shadow-xs transition-shadow hover:shadow-md"
          title="点击放大查看高清原图"
        >
          <img
            src={resolvedSrc}
            alt={alt ?? '定量图'}
            loading="lazy"
            className={cn('max-h-[28rem] w-auto max-w-full object-contain', className)}
          />
          <span className="bg-background/85 text-foreground pointer-events-none absolute end-2 bottom-2 flex items-center gap-1 rounded-md border px-2 py-1 text-xs opacity-0 shadow-xs transition-opacity group-hover/img:opacity-100">
            <Maximize2Icon className="size-3" />
            放大
          </span>
        </button>
        {alt !== undefined && alt.trim() !== '' && (
          <span className="text-muted-foreground text-xs leading-relaxed">{alt}</span>
        )}
      </span>
      {zoomed && (
        <Modal
          label={alt ?? '查看原图'}
          onClose={() => setZoomed(false)}
          className="flex max-h-[92dvh] w-[min(72rem,96vw)] flex-col items-center gap-3 overflow-auto p-4"
        >
          <img
            src={resolvedSrc}
            alt={alt ?? '定量图'}
            className="max-h-[82dvh] w-auto max-w-full rounded-lg object-contain"
          />
          {alt !== undefined && alt.trim() !== '' && (
            <p className="text-muted-foreground text-center text-xs">{alt}</p>
          )}
        </Modal>
      )}
    </>
  );
};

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
      componentsByLanguage={LANGUAGE_OVERRIDES}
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
  img: (props) => <MarkdownImage {...props} />,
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
  ...(mdComponents as Components),
  pre: ({ className, children, ...props }) => {
    const child: unknown = Array.isArray(children) ? children[0] : children;
    if (
      typeof child === 'object' &&
      child !== null &&
      'props' in child &&
      typeof (child as { props?: { className?: unknown; children?: unknown } }).props?.className ===
        'string' &&
      (child as { props: { className: string } }).props.className.includes('language-mermaid')
    ) {
      const rawChildren = (child as { props: { children?: unknown } }).props.children;
      const codeText =
        typeof rawChildren === 'string'
          ? rawChildren
          : Array.isArray(rawChildren)
            ? rawChildren.filter((x): x is string => typeof x === 'string').join('')
            : '';
      return <MermaidDiagram code={codeText} />;
    }
    return (
      <pre
        className={cn(
          'aui-md-pre bg-code my-[0.65rem] overflow-x-auto rounded-[0.6rem] border p-3.5 font-mono text-[0.8rem] leading-relaxed',
          className,
        )}
        {...props}
      >
        {children}
      </pre>
    );
  },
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
