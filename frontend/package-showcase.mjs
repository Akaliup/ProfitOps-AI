import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { build } from 'vite'

const [source, output] = process.argv.slice(2)
const cases = await readFile(source, 'utf8')
const result = await build({
  configFile: false, envFile: false, publicDir: false,
  esbuild: { jsx: 'automatic' },
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    write: false, cssCodeSplit: false,
    lib: { entry: 'src/showcase/offline.tsx', formats: ['iife'], name: 'ProfitOps' },
  },
})
const files = (Array.isArray(result) ? result[0] : result).output
const bundle = files.find(file => file.type === 'chunk').code
const styles = files.find(file => file.fileName.endsWith('.css')).source
const html = await readFile('showcase.html', 'utf8')
const page = html.replace('</head>', () => '<style>' + styles + '</style></head>')
  .replace(/<script type="module".*?<\/script>/, () =>
    '<script id="samples" type="application/json">' + cases.replaceAll('<', '\\u003c') +
    '</script><script>' + bundle.replace(/<\/script/gi, '<\\/script') + '</script>')
await writeFile(join(output, 'index.html'), page)
