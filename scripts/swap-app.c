#include <stdio.h>

// Node 的 rename 不能交换两个非空目录。原子交换失败时保留原应用，不提权。
int main(int argc, char **argv) {
  if (argc != 3) return 1;
  return renamex_np(argv[1], argv[2], RENAME_SWAP) == 0 ? 0 : 1;
}
