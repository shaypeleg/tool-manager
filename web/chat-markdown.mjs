export function createChatMarkdown(MarkdownIt) {
  const markdown = new MarkdownIt({ html: false, breaks: true });
  markdown.renderer.rules.image = (tokens, index) => markdown.utils.escapeHtml(tokens[index].content);
  markdown.renderer.rules.table_open = () => '<div class="markdown-table"><table>\n';
  markdown.renderer.rules.table_close = () => '</table></div>\n';
  markdown.validateLink = href => {
    try {
      const url = new URL(href);
      return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password;
    } catch { return false; }
  };
  return markdown;
}
