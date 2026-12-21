import { Image, Modal, UnstyledButton } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';

/** A photo that opens large when clicked. */
export function ZoomImage({ src, h, w }: { src: string; h: number; w?: number }) {
  const [opened, { open, close }] = useDisclosure();
  return (
    <>
      <UnstyledButton onClick={open} aria-label="View photo larger" style={{ display: 'block', width: w ?? '100%', cursor: 'zoom-in' }}>
        <Image src={src} radius="sm" h={h} w={w} fit="cover" alt="" />
      </UnstyledButton>
      <Modal opened={opened} onClose={close} size="xl" centered title="Photo">
        <Image src={src} mah="75vh" fit="contain" alt="" />
      </Modal>
    </>
  );
}
