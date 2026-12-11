/**
 * 把扁平的文件路径变成目录树。
 * 文件本身不需要「目录」实体——`css/a.css` 里的 css 就是目录，
 * 这样 zip 导入、AI 写文件、用户上传都走同一套存储，不必同步目录表。
 */
export interface FileTreeNode {
  name: string
  /** 文件的完整路径，或目录的前缀（不带结尾 /） */
  path: string
  dir: boolean
  children: FileTreeNode[]
}

function byName(a: FileTreeNode, b: FileTreeNode): number {
  if (a.dir !== b.dir) return a.dir ? -1 : 1
  return a.name.localeCompare(b.name)
}

/** 目录排前面、同级按名字排；同名的目录和文件可以共存（极端情况不至于丢文件） */
export function buildFileTree(files: Array<{ path: string }>, extraDirs: string[] = []): FileTreeNode[] {
  const root: FileTreeNode = { name: '', path: '', dir: true, children: [] }
  for (const file of files) {
    const parts = file.path.split('/').filter(Boolean)
    let node = root
    for (let i = 0; i < parts.length; i++) {
      const isDir = i < parts.length - 1
      const at = parts.slice(0, i + 1).join('/')
      let child = node.children.find((item) => item.name === parts[i] && item.dir === isDir)
      if (!child) {
        child = { name: parts[i], path: at, dir: isDir, children: [] }
        node.children.push(child)
      }
      node = child
    }
  }
  // 显式建的空目录：本地图里没有文件，也要把它显示出来
  for (const dir of extraDirs) {
    const parts = dir.split('/').filter(Boolean)
    let node = root
    for (const part of parts) {
      const at = node.path ? `${node.path}/${part}` : part
      let child = node.children.find((item) => item.name === part && item.dir)
      if (!child) {
        child = { name: part, path: at, dir: true, children: [] }
        node.children.push(child)
      }
      node = child
    }
  }
  const sort = (nodes: FileTreeNode[]) => {
    nodes.sort(byName)
    for (const item of nodes) sort(item.children)
  }
  sort(root.children)
  return root.children
}

/** 目录里有多少个文件（递归），用来在树节点上显示数量 */
export function countUnder(node: FileTreeNode): number {
  if (!node.dir) return 1
  return node.children.reduce((sum, child) => sum + countUnder(child), 0)
}
