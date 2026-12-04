const list = document.querySelector('#tasks')
const editor = document.querySelector('#editor')
const heading = document.querySelector('#editor-title')
const form = document.querySelector('#task-form')
const notice = document.querySelector('#notice')
const error = document.querySelector('#form-error')
const newTask = document.querySelector('#new-task')
const markers = JSON.parse(list.dataset.markers)
let editing = null
let returnFocus = newTask
let saving = false

function openEditor(task, trigger) {
  if (saving) return
  editing = task
  returnFocus = trigger
  heading.textContent = task ? 'Edit task' : 'New task'
  form.elements.title.value = task?.title ?? ''
  form.elements.destination.value = task?.destination ?? 'private'
  form.elements.status.value = task?.status ?? 'todo'
  form.elements.date.value = task?.date ?? ''
  error.textContent = ''
  notice.textContent = ''
  editor.hidden = false
  form.elements.title.focus()
}

function closeEditor() {
  editor.hidden = true
  editing = null
  const target = list.querySelector(`[data-task-id="${returnFocus.dataset.taskId ?? ''}"]`) ?? newTask
  target.focus()
}

async function api(path, options) {
  const response = await fetch(path, options)
  const body = await response.json()
  if (!response.ok) throw new Error(body.error ?? 'Could not load tasks.')
  return body
}

function span(className, text) {
  const element = document.createElement('span')
  element.className = className
  element.textContent = text
  return element
}

const SYNC_LABELS = { pending: 'Pending', synced: 'Synced', 'needs-attention': 'Needs attention' }

function syncCell(task) {
  const cell = span('sync', task.sync === null ? '' : SYNC_LABELS[task.sync.state])
  if (task.sync !== null) cell.dataset.sync = task.sync.state
  if (task.sync?.error) cell.title = task.sync.error
  return cell
}

function notionLink(task) {
  const url = task.sync?.state === 'synced' ? task.sync.url : null
  if (url === null || !url.startsWith('https://')) return span('notion-link', '')
  const link = document.createElement('a')
  link.className = 'notion-link'
  link.href = url
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  link.textContent = 'Open'
  link.setAttribute('aria-label', `Open ${task.title} in Notion`)
  return link
}

function drawTasks(tasks) {
  const rows = tasks.map(task => {
    const row = document.createElement('li')
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'task'
    button.dataset.taskId = task.id
    button.dataset.status = task.status
    const name = span('task-name', '')
    const marker = span('marker', markers[task.status])
    marker.setAttribute('aria-label', task.status)
    marker.title = task.reason ?? task.status
    name.append(marker, span('task-title', task.title))
    button.append(name, span('destination', task.destination), span('date', task.date ?? '—'), syncCell(task))
    button.addEventListener('click', () => openEditor(task, button))
    row.className = 'row'
    row.append(button, notionLink(task))
    return row
  })
  if (rows.length === 0) {
    const empty = document.createElement('li')
    empty.className = 'empty'
    empty.textContent = 'No tasks yet.'
    rows.push(empty)
  }
  list.replaceChildren(...rows)
}

async function refresh() {
  drawTasks(await api('/api/tasks'))
}

newTask.addEventListener('click', () => openEditor(null, newTask))
document.querySelector('#cancel').addEventListener('click', () => {
  if (!saving) closeEditor()
})

form.addEventListener('submit', async event => {
  event.preventDefault()
  if (saving) return
  const fields = Object.fromEntries(new FormData(form))
  fields.title = fields.title.trim()
  fields.date ||= null
  const patch = editing === null ? fields : Object.fromEntries(
    Object.entries(fields).filter(([key, value]) => value !== editing[key]),
  )
  const isEdit = editing !== null
  const saveButton = form.querySelector('[type="submit"]')
  saving = true
  saveButton.disabled = true
  error.textContent = ''
  try {
    await api(isEdit ? `/api/tasks/${editing.id}` : '/api/tasks', {
      method: isEdit ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    })
    notice.textContent = isEdit ? 'Task saved.' : 'Task created.'
    try {
      await refresh()
    } catch {
      notice.textContent += ' Reload this page to refresh the list.'
    }
    closeEditor()
  } catch (failure) {
    error.textContent = failure.message
  } finally {
    saving = false
    saveButton.disabled = false
  }
})

refresh().catch(failure => { notice.textContent = failure.message })
