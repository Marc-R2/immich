variable "IMMICH_VERSION" {
  default = ""
}

variable "BUILD_SOURCE_COMMIT" {
  default = ""
}

variable "TAGS" {
  default = "immich-server:dexov"
}

target "server-build" {
  context    = "."
  dockerfile = "server/Dockerfile"
  target     = "server"
}

target "default" {
  context    = "."
  dockerfile = "dexov/Dockerfile"
  contexts = {
    server-build = "target:server-build"
  }
  args = {
    IMMICH_VERSION      = IMMICH_VERSION
    BUILD_SOURCE_COMMIT = BUILD_SOURCE_COMMIT
  }
  tags = split(",", TAGS)
}
