(advice-add 'timer-event-handler :around
            (lambda (orig-fun timer)
              (condition-case err
                  (funcall orig-fun timer)
                (error (message "Timer failed! Timer: %s, Error: %s" timer err)
                       (signal (car err) (cdr err))))))
