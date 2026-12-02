#!/bin/sh
# Radar Prism: the agent's installer used to be at this address, and was piped
# straight into a root shell. It is now at /agent/install.sh with a signature
# beside it, and is checked against the release key before it runs.
#
# This file is what a command from before still reaches. It changes nothing on
# the machine and says where to look.
main() {
  {
    echo 'radar-prism: nothing was changed on this machine.'
    echo 'radar-prism: the installer is no longer piped into a shell. It is downloaded with its signature and checked first.'
    echo 'radar-prism:   To install or update: open the panel and copy the lines it gives, under "Add server" or on the server'"'"'s page.'
    echo 'radar-prism:   To remove an agent: the panel gives the lines when you delete the server.'
  } >&2
  exit 1
}

main "$@"
