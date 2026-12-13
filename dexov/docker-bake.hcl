variable "BUILD_ID" {
  default = ""
}

variable "BUILD_SOURCE_COMMIT" {
  default = ""
}

variable "TAGS" {
  default = "immich-server:dexov"
}

target "immich-build" {
  context    = "."
  dockerfile = "server/Dockerfile"
  args = {
    BUILD_ID            = BUILD_ID
    BUILD_IMAGE         = "ghcr.io/marc-r2/immich-server"
    BUILD_SOURCE_REF    = "dexov"
    BUILD_SOURCE_COMMIT = BUILD_SOURCE_COMMIT
  }
}

target "default" {
  context    = "."
  dockerfile = "dexov/Dockerfile"
  contexts = {
    immich-build = "target:immich-build"
  }
  args = {
    BUILD_SOURCE_COMMIT = BUILD_SOURCE_COMMIT
  }
  tags = split(",", TAGS)
}
