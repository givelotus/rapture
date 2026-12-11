/** @jest-environment jsdom */
import { mount } from '@vue/test-utils'
import ChatMessageBlob from './ChatMessageBlob.vue'

describe('ChatMessageBlob.vue', () => {
  const originalCreateObjectURL = URL.createObjectURL
  const originalRevokeObjectURL = URL.revokeObjectURL

  beforeEach(() => {
    URL.createObjectURL = jest.fn(() => 'blob:mock-download-url')
    URL.revokeObjectURL = jest.fn()
  })

  afterEach(() => {
    URL.createObjectURL = originalCreateObjectURL
    URL.revokeObjectURL = originalRevokeObjectURL
  })

  it('displays and downloads using sanitized BlobItem.filename', async () => {
    const clickSpy = jest.fn()
    let anchorDownload = ''
    const origCreateElement = document.createElement.bind(document)
    const createSpy = jest
      .spyOn(document, 'createElement')
      .mockImplementation((tag: string) => {
        const el = origCreateElement(tag)
        if (tag === 'a') {
          Object.defineProperty(el, 'click', {
            value: () => {
              anchorDownload = (el as HTMLAnchorElement).download
              clickSpy()
            },
          })
        }
        return el
      })

    const wrapper = mount(ChatMessageBlob, {
      props: {
        item: {
          type: 'blob',
          mimeType: 'application/pdf',
          data: Uint8Array.of(0x25, 0x50, 0x44, 0x46),
          filename: '../secret/quarterly-report.pdf',
        },
      },
      global: {
        mocks: {
          $t: (key: string) => key,
        },
      },
    })

    expect(
      wrapper.get('[data-testid="chat-message-blob-filename"]').text(),
    ).toBe('quarterly-report.pdf')

    await wrapper
      .get('[data-testid="chat-message-blob-download"]')
      .trigger('click')
    expect(clickSpy).toHaveBeenCalledTimes(1)
    expect(anchorDownload).toBe('quarterly-report.pdf')
    createSpy.mockRestore()
  })

  it('falls back to MIME extension or attachment.bin when filename is omitted', async () => {
    let anchorDownload = ''
    const origCreateElement = document.createElement.bind(document)
    const createSpy = jest
      .spyOn(document, 'createElement')
      .mockImplementation((tag: string) => {
        const el = origCreateElement(tag)
        if (tag === 'a') {
          Object.defineProperty(el, 'click', {
            value: () => {
              anchorDownload = (el as HTMLAnchorElement).download
            },
          })
        }
        return el
      })

    const pdfWrapper = mount(ChatMessageBlob, {
      props: {
        item: {
          type: 'blob',
          mimeType: 'application/pdf',
          data: Uint8Array.of(1, 2),
        },
      },
      global: { mocks: { $t: (key: string) => key } },
    })
    await pdfWrapper
      .get('[data-testid="chat-message-blob-download"]')
      .trigger('click')
    expect(anchorDownload).toBe('attachment.pdf')

    const binWrapper = mount(ChatMessageBlob, {
      props: {
        item: {
          type: 'blob',
          mimeType: 'application/octet-stream',
          data: Uint8Array.of(1, 2),
        },
      },
      global: { mocks: { $t: (key: string) => key } },
    })
    await binWrapper
      .get('[data-testid="chat-message-blob-download"]')
      .trigger('click')
    expect(anchorDownload).toBe('attachment.bin')
    createSpy.mockRestore()
  })
})
