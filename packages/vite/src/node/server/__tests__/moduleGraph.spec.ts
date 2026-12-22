import { describe, expect, it } from 'vitest'
import type { ModuleNode } from '../mixedModuleGraph'
import { ModuleGraph } from '../mixedModuleGraph'
import { EnvironmentModuleGraph } from '../moduleGraph'

describe('moduleGraph', () => {
  describe('invalidateModule', () => {
    it('removes an ssr error', async () => {
      const moduleGraph = new EnvironmentModuleGraph('ssr', async (url) => ({
        id: url,
      }))
      const entryUrl = '/x.js'

      const entryModule = await moduleGraph.ensureEntryFromUrl(entryUrl, false)
      entryModule.ssrError = new Error(`unable to execute module`)

      expect(entryModule.ssrError).toBeInstanceOf(Error)
      moduleGraph.invalidateModule(entryModule)
      expect(entryModule.ssrError).toBeNull()
    })

    it('ensureEntryFromUrl should based on resolvedId', async () => {
      const moduleGraph = new EnvironmentModuleGraph('client', async (url) => {
        if (url === '/xx.js') {
          return { id: '/x.js' }
        } else {
          return { id: url }
        }
      })
      const meta = { vite: 'test' }

      const mod1 = await moduleGraph.ensureEntryFromUrl('/x.js', false)
      mod1.meta = meta
      const mod2 = await moduleGraph.ensureEntryFromUrl('/xx.js', false)
      expect(mod2.meta).toStrictEqual(meta)
    })

    it('ensure backward compatibility', async () => {
      const clientModuleGraph = new EnvironmentModuleGraph(
        'client',
        async (url) => ({ id: url }),
      )
      const ssrModuleGraph = new EnvironmentModuleGraph('ssr', async (url) => ({
        id: url,
      }))
      const moduleGraph = new ModuleGraph({
        client: () => clientModuleGraph,
        ssr: () => ssrModuleGraph,
      })

      const addBrowserModule = (url: string) =>
        clientModuleGraph.ensureEntryFromUrl(url)
      const getBrowserModule = (url: string) =>
        clientModuleGraph.getModuleById(url)

      const addServerModule = (url: string) =>
        ssrModuleGraph.ensureEntryFromUrl(url)
      const getServerModule = (url: string) => ssrModuleGraph.getModuleById(url)

      const clientModule1 = await addBrowserModule('/1.js')
      const ssrModule1 = await addServerModule('/1.js')
      const module1 = moduleGraph.getModuleById('/1.js')!
      expect(module1._clientModule).toBe(clientModule1)
      expect(module1._ssrModule).toBe(ssrModule1)

      const module2b = await moduleGraph.ensureEntryFromUrl('/b/2.js')
      const module2s = await moduleGraph.ensureEntryFromUrl('/s/2.js')
      expect(module2b._clientModule).toBe(getBrowserModule('/b/2.js'))
      expect(module2s._ssrModule).toBe(getServerModule('/s/2.js'))

      const importersUrls = ['/1/a.js', '/1/b.js', '/1/c.js']
      ;(await Promise.all(importersUrls.map(addBrowserModule))).forEach((mod) =>
        clientModule1.importers.add(mod),
      )
      ;(await Promise.all(importersUrls.map(addServerModule))).forEach((mod) =>
        ssrModule1.importers.add(mod),
      )

      expect(module1.importers.size).toBe(importersUrls.length)

      const clientModule1importersValues = [...clientModule1.importers]
      const ssrModule1importersValues = [...ssrModule1.importers]

      const module1importers = module1.importers
      const module1importersValues = [...module1importers.values()]
      expect(module1importersValues).toHaveLength(importersUrls.length)
      expect(module1importersValues[1]._clientModule).toBe(
        clientModule1importersValues[1],
      )
      expect(module1importersValues[1]._ssrModule).toBe(
        ssrModule1importersValues[1],
      )

      const module1importersFromForEach: ModuleNode[] = []
      module1.importers.forEach((imp) => {
        moduleGraph.invalidateModule(imp)
        module1importersFromForEach.push(imp)
      })
      expect(module1importersFromForEach).toHaveLength(importersUrls.length)
      expect(module1importersFromForEach[1]._clientModule).toBe(
        clientModule1importersValues[1],
      )
      expect(module1importersFromForEach[1]._ssrModule).toBe(
        ssrModule1importersValues[1],
      )
    })
  })

  describe('deleted files', () => {
    const createGraph = () =>
      new EnvironmentModuleGraph('client', async (url) => ({ id: url }))

    it('removes the modules of a deleted file that nothing imports', async () => {
      const moduleGraph = createGraph()
      for (let i = 0; i < 20; i++) {
        const mod = await moduleGraph.ensureEntryFromUrl(`/gen-${i}.js`)
        moduleGraph.updateModuleTransformResult(mod, {
          code: '',
          map: null,
          etag: `etag-${i}`,
        })
        moduleGraph.onFileDelete(`/gen-${i}.js`)
        moduleGraph._removeDeletedModules(
          moduleGraph.getModulesByFile(`/gen-${i}.js`)!,
        )
      }
      expect(moduleGraph.idToModuleMap.size).toBe(0)
      expect(moduleGraph.urlToModuleMap.size).toBe(0)
      expect(moduleGraph.fileToModulesMap.size).toBe(0)
      expect(moduleGraph.etagToModuleMap.size).toBe(0)
      expect(moduleGraph._unresolvedUrlToModuleMap.size).toBe(0)
      expect(moduleGraph._deletedFiles.size).toBe(0)
    })

    it('keeps the modules of a deleted file while a module imports them', async () => {
      const moduleGraph = createGraph()
      const importer = await moduleGraph.ensureEntryFromUrl('/main.js')
      await moduleGraph.updateModuleInfo(
        importer,
        new Set(['/dep.js']),
        null,
        new Set(),
        null,
        false,
      )
      const dep = (await moduleGraph.getModuleByUrl('/dep.js'))!

      moduleGraph.onFileDelete('/dep.js')
      moduleGraph._removeDeletedModules(
        moduleGraph.getModulesByFile('/dep.js')!,
      )
      expect(moduleGraph.getModuleById('/dep.js')).toBe(dep)

      // the importer drops the import, as importAnalysis then prunes it
      const pruned = await moduleGraph.updateModuleInfo(
        importer,
        new Set(),
        null,
        new Set(),
        null,
        false,
      )
      expect(pruned).toStrictEqual(new Set([dep]))
      moduleGraph._removeDeletedModules(pruned!)
      expect(moduleGraph.getModuleById('/dep.js')).toBeUndefined()
      expect(moduleGraph.getModulesByFile('/dep.js')).toBeUndefined()
      expect(moduleGraph.urlToModuleMap.has('/dep.js')).toBe(false)
    })

    it('keeps the modules of a file that was created again', async () => {
      const moduleGraph = createGraph()
      const mod = await moduleGraph.ensureEntryFromUrl('/dep.js')
      moduleGraph.onFileDelete('/dep.js')
      moduleGraph._onFileCreate('/dep.js')
      moduleGraph._removeDeletedModules([mod])
      expect(moduleGraph.getModuleById('/dep.js')).toBe(mod)
    })

    it('imports a re-created file with the HMR timestamp of its removed module', async () => {
      const moduleGraph = createGraph()
      const mod = await moduleGraph.ensureEntryFromUrl('/dep.js')
      mod.lastHMRTimestamp = 1234
      moduleGraph.onFileDelete('/dep.js')
      moduleGraph._removeDeletedModules([mod])
      expect(moduleGraph.getModuleById('/dep.js')).toBeUndefined()

      const recreated = await moduleGraph.ensureEntryFromUrl('/dep.js')
      expect(recreated).not.toBe(mod)
      expect(recreated.lastHMRTimestamp).toBe(1234)
      expect(moduleGraph._removedModuleTimestamps.size).toBe(0)
    })

    it('resolves a url again once its file is created', async () => {
      let exists = false
      const moduleGraph = new EnvironmentModuleGraph('ssr', async (url) =>
        exists ? { id: `/root${url}` } : null,
      )
      const missing = await moduleGraph.ensureEntryFromUrl('/src/later.js')
      expect(missing.id).toBe('/src/later.js')

      exists = true
      moduleGraph._onFileCreate('/root/src/later.js')
      const mod = await moduleGraph.ensureEntryFromUrl('/src/later.js')
      expect(mod.id).toBe('/root/src/later.js')
      expect(moduleGraph.getModuleById('/src/later.js')).toBeUndefined()
      expect(moduleGraph._unresolvedModules.size).toBe(0)
    })
  })
})
